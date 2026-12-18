import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getAiProvider } from "@/services/ai";
import type { ParsedMessage } from "@/services/ai";
import { getWhatsAppProviderFor, type WhatsAppButton } from "@/services/whatsapp";
import { WhatsAppSendError } from "@/services/whatsapp/provider";
import { isSavedContact } from "@/services/saved-contacts";
import {
  createStaticPixPayment,
  findPendingOrderPix,
  pixKeyTypeLabel,
  storeHasPix,
  storePixQrUrl,
  type StorePixConfig,
} from "@/services/payment/pix-static";
import { normalizeText } from "@/lib/text";
import {
  getCategoryEmoji,
  getProduct,
  partTypeWords,
  searchProduct,
  searchProductAmong,
  type SerializedProduct,
} from "@/services/stock";
import { cancelOrder, createOrderFromCart } from "@/services/orders";
import { isStoreOperational, resolveStoreWhatsAppConfig } from "@/services/store";

type CartItem = {
  productId: string;
  name: string;
  categoryName: string | null;
  unitPrice: number;
  quantity: number;
};

type ConversationContext = {
  lastProduct?: { id: string; name: string; quantity: number };
  /** Opções da última lista "Temos algumas opções" — a próxima mensagem escolhe entre elas primeiro. */
  lastOptions?: string[];
  /** Tipo de peça que o cliente está procurando ("bateria"), para a próxima mensagem só com o modelo ("Redmi 13C"). */
  lastPartWords?: string[];
  cart?: CartItem[];
  pendingOrderId?: string;
};

const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function readContext(raw: Prisma.JsonValue): ConversationContext {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as ConversationContext;
  return {};
}

async function getOrCreateCustomer(storeId: string, phone: string, name?: string) {
  return db.customer.upsert({
    where: { storeId_whatsappPhone: { storeId, whatsappPhone: phone } },
    update: name ? { name } : {},
    create: { storeId, whatsappPhone: phone, name },
  });
}

async function getOrCreateConversation(storeId: string, customerId: string) {
  const existing = await db.conversation.findFirst({
    where: { storeId, customerId },
    orderBy: { lastMessageAt: "desc" },
  });
  if (existing) return existing;

  return db.conversation.create({
    data: { storeId, customerId, status: "BOT", context: {} },
  });
}

async function saveMessage(
  conversationId: string,
  direction: "IN" | "OUT",
  content: string,
  messageType: "TEXT" | "BUTTONS" | "IMAGE" = "TEXT"
): Promise<string> {
  const message = await db.message.create({ data: { conversationId, direction, content, messageType }, select: { id: true } });
  return message.id;
}

/**
 * Envia pelo WhatsApp e registra na mensagem salva se saiu ou não. Antes, uma
 * recusa da Meta só ia pro log e o painel mostrava a resposta como enviada.
 * Não relança o erro: as outras mensagens da resposta ainda são tentadas.
 */
async function deliver(messageId: string, send: () => Promise<string | void>): Promise<boolean> {
  try {
    const whatsappMessageId = await send();
    await db.message.update({
      where: { id: messageId },
      data: { whatsappMessageId: whatsappMessageId || null, deliveryStatus: "sent", deliveryError: null },
    });
    return true;
  } catch (error) {
    const reason = error instanceof WhatsAppSendError ? error.message : "Erro ao enviar pelo WhatsApp. Tente de novo.";
    console.error("[deliver] envio falhou", messageId, error);
    await db.message.update({ where: { id: messageId }, data: { deliveryStatus: "failed", deliveryError: reason } });
    return false;
  }
}

/**
 * Resposta sobre uma peça. Com `showStock` desligado (configuração da loja), a
 * Donna não fala nada de estoque: nem quantidade, nem a palavra "estoque".
 */
function buildProductReply(product: SerializedProduct, requestedQuantity: number, showStock: boolean): string {
  const emoji = getCategoryEmoji(product.categoryName);

  if (!showStock) {
    if (product.stockQuantity <= 0) {
      return ["Essa peça não está disponível no momento.", `${emoji} ${product.name}`, "Quer falar com um atendente?"].join("\n");
    }
    if (product.stockQuantity < requestedQuantity) {
      return [
        `${emoji} ${product.name}`,
        `💰 ${currency.format(product.price)} cada`,
        "Para essa quantidade, um atendente confirma o pedido com você. Quer falar com um atendente?",
      ].join("\n");
    }
  }

  if (product.stockQuantity <= 0) {
    return [
      "Infelizmente estamos sem estoque dessa peça no momento.",
      `${emoji} ${product.name}`,
      "❌ Disponível: 0 unidades",
      "Deseja falar com um atendente?",
    ].join("\n");
  }

  if (product.stockQuantity < requestedQuantity) {
    return [
      `Temos somente ${product.stockQuantity} unidades disponíveis.`,
      `📦 Estoque atual: ${product.stockQuantity}`,
      `Se quiser levar as ${product.stockQuantity} unidades, toque em "Adicionar" 👇`,
    ].join("\n");
  }

  const lines = ["Sim! Temos disponível:", `${emoji} ${product.name}`];

  if (requestedQuantity > 1) {
    lines.push(`💰 ${currency.format(product.price)} cada`);
    lines.push(`Quantidade: ${requestedQuantity}`);
    lines.push(`💰 Total: ${currency.format(product.price * requestedQuantity)}`);
  } else {
    lines.push(`💰 ${currency.format(product.price)}`);
  }

  if (showStock) lines.push(`📦 Estoque: ${product.stockQuantity} unidades`);
  lines.push('Para levar, toque em "Adicionar" 👇');

  return lines.join("\n");
}

const NUMBER_EMOJI = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣"];

function optionLine(option: SerializedProduct, index: number, showStock: boolean): string {
  const stock = option.stockQuantity > 0 ? currency.format(option.price) : showStock ? "sem estoque" : "indisponível";
  return `${NUMBER_EMOJI[index] ?? `${index + 1}.`} ${option.name} — ${stock}`;
}

const ORDINALS = ["primeir", "segund", "terceir", "quart", "quint", "sext", "setim", "oitav", "non"];

/**
 * Cliente respondeu a lista numerada com a posição: "2", "2️⃣", "a 2", "opção 2",
 * "quero a segunda", "nº 3". Devolve o índice (0-based) ou null se não for isso.
 * Só vale número de 1 até o tamanho da lista — "11" ou "12" continuam sendo modelo.
 */
function parseOptionChoice(text: string, optionCount: number): number | null {
  const normalized = text
    .replace(/([1-9])\uFE0F?\u20E3/g, "$1")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const withoutFiller = normalized
    .replace(/^(?:eu )?(?:quero|queria|vou querer|vou levar|pode ser|manda|me ve|prefiro)\s+/, "")
    .replace(/^(?:a|o|n|no|numero|opcao|op|item)\s+/, "")
    .replace(/^(?:a|o|n|no|numero|opcao|op|item)\s+/, "")
    .replace(/\s+(?:opcao|op|por favor|pfv|pf)$/, "")
    .trim();

  let index: number | null = null;
  if (/^\d{1,2}$/.test(withoutFiller)) index = Number(withoutFiller) - 1;
  else {
    const ordinal = ORDINALS.findIndex((stem) => new RegExp(`^${stem}[oa]$`).test(withoutFiller));
    if (ordinal !== -1) index = ordinal;
  }
  return index !== null && index >= 0 && index < optionCount ? index : null;
}

/** Vários produtos servem pro que o cliente disse — lista e pergunta o modelo em vez de chutar. */
function buildAmbiguousReply(options: SerializedProduct[], showStock: boolean): string {
  const lines = ["Temos algumas opções 🙂"];
  options.forEach((option, index) => lines.push(optionLine(option, index, showStock)));
  lines.push("Qual delas você quer? Responda com o número da opção 🙂 Se for para outro aparelho, me diga o modelo.");
  return lines.join("\n");
}

function cartTotal(cart: CartItem[]): number {
  return cart.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
}

function addToCart(cart: CartItem[], item: CartItem): CartItem[] {
  const existingIndex = cart.findIndex((line) => line.productId === item.productId);
  if (existingIndex === -1) return [...cart, item];

  const updated = [...cart];
  updated[existingIndex] = { ...updated[existingIndex], quantity: updated[existingIndex].quantity + item.quantity };
  return updated;
}

function buildCartReply(cart: CartItem[]): string {
  const lines = ["🛒 Seu carrinho:"];
  for (const item of cart) {
    const emoji = getCategoryEmoji(item.categoryName);
    const subtotal = item.unitPrice * item.quantity;
    lines.push(`${emoji} ${item.name} — ${item.quantity}x ${currency.format(item.unitPrice)} = ${currency.format(subtotal)}`);
  }
  lines.push(`💰 Total: ${currency.format(cartTotal(cart))}`);
  lines.push('Quer mais alguma peça? É só me dizer qual. Para fechar a compra, toque em "Finalizar carrinho" 👇');
  return lines.join("\n");
}

function shortOrderId(orderId: string): string {
  return orderId.slice(-6).toUpperCase();
}

/**
 * Ao finalizar o carrinho a Donna não gera cobrança sozinha: o pedido fica
 * PENDING e a conversa vai pra fila de atendimento, onde um humano manda o
 * link de pagamento. O resumo fica salvo no histórico, então o atendente vê
 * o pedido ao abrir a conversa no painel.
 */
function buildCheckoutHandoffReply(cart: CartItem[], orderId: string, total: number): string {
  const lines = [`Perfeito! Seu pedido #${shortOrderId(orderId)} ficou:`];
  for (const item of cart) {
    const emoji = getCategoryEmoji(item.categoryName);
    lines.push(`${emoji} ${item.name} — Quantidade: ${item.quantity}`);
  }
  lines.push(`💰 Total: ${currency.format(total)}`);
  lines.push("Vou te transferir para um atendente, que já vai te enviar o link de pagamento 🙋‍♀️");
  return lines.join("\n");
}

/** Fechamento com Pix da loja: resumo + instruções; o QR vai como imagem e o código numa mensagem só dele. */
function buildPixCheckoutReply(cart: CartItem[], orderId: string, total: number, hasQrImage: boolean): string {
  const lines = [`Perfeito! Seu pedido #${shortOrderId(orderId)} ficou:`];
  for (const item of cart) {
    const emoji = getCategoryEmoji(item.categoryName);
    lines.push(`${emoji} ${item.name} — Quantidade: ${item.quantity}`);
  }
  lines.push(`💰 Total: ${currency.format(total)}`);
  lines.push(
    hasQrImage
      ? "💠 Para pagar com Pix, leia o QR Code acima ou copie o código que vou mandar logo abaixo 👇"
      : "💠 Para pagar com Pix, copie o código que vou mandar logo abaixo e cole no app do seu banco (Pix copia e cola) 👇"
  );
  lines.push("Depois de pagar, manda o comprovante aqui que um atendente confirma o seu pedido 🙋‍♀️");
  return lines.join("\n");
}

function buildPendingOrderHandoffReply(orderId: string): string {
  return `Seu pedido #${shortOrderId(orderId)} já está separado! Vou te passar para um atendente, que vai te enviar o link de pagamento 🙋‍♀️`;
}


const HUMAN_HANDOFF_REPLY =
  "Combinado! Vou te transferir para um atendente humano, só um instante 🙋‍♀️";

// Foto, áudio, vídeo ou arquivo sem texto: o webhook manda um marcador assim.
const MEDIA_MARKER = /^\[(foto|audio|áudio|video|vídeo|arquivo)\]$/i;
const MEDIA_REPLY =
  'Recebi! 🙂 Mas ainda não consigo ver fotos e vídeos nem ouvir áudios. Me escreve o nome da peça e o modelo do aparelho (ex.: "bateria Redmi 13C") que eu já te passo o valor.';

// Ferramenta "chave" (de fenda, Philips...) não é pedido de chave Pix.
const TOOL_KEY = /\bchaves?\s+(?:de\s+)?(?:fenda|philips|phillips|torx|allen|pentalobe|estrela|tri|y|precisao|magnetica|boca|abertura|teste)\b/;
const PIX_REQUEST_PATTERNS = [
  /\bpix\b/,
  /\b(?:sua|seu|tua|a|qual|manda|mande|envia|envie|passa|passe|me da|me de)\s+(?:a\s+|sua\s+)?chave\b/,
  /\bchave\s+(?:de\s+)?(?:voces|vcs|vc|voce|da loja|pra pagar|para pagar|pagamento)\b/,
  /\bdados\s+(?:bancarios|pra pagar|para pagar|para pagamento|do pagamento|de pagamento)\b/,
  /\bcomo\s+(?:eu\s+)?(?:faco|faz|posso)\s+(?:pra|para)\s+pagar\b/,
  /\bcomo\s+(?:eu\s+)?pago\b/,
];

/** Cliente pediu o Pix/a chave da loja ("me envia o pix de vocês", "me manda sua chave"). */
function isPixRequest(text: string): boolean {
  const normalized = normalizeText(text);
  if (TOOL_KEY.test(normalized) && !/\bpix\b/.test(normalized)) return false;
  return PIX_REQUEST_PATTERNS.some((pattern) => pattern.test(normalized));
}

function needModelReply(partWords: string[]): string {
  const part = partWords[0];
  return part
    ? `Temos várias opções de ${part} 🙂 Para qual aparelho? Me diga a marca e o modelo (ex.: Redmi 13C, iPhone 11, Moto G22).`
    : "Para qual aparelho? Me diga a marca e o modelo (ex.: Redmi 13C, iPhone 11, Moto G22).";
}

// Não entendeu: passa de verdade para um atendente (a conversa vai para
// "Aguardando atendente" e o painel apita), em vez de só sugerir.
const FALLBACK_REPLY = "Não entendi muito bem 😅 Vou te passar para um atendente, só um instante 🙋‍♀️";

const THANKS_REPLY = "De nada! 😊 Se precisar de mais alguma peça, é só me chamar.";

/** "obrigado", "valeu", "ok", "beleza"... sem nada a fazer: agradece em vez de chamar atendente. */
function isAcknowledgement(text: string): boolean {
  const normalized = normalizeText(text);
  return (
    /^(?:(?:muito )?obrigad[oa]s?(?: (?:viu|mesmo|pela atencao|por tudo|amigo|amiga))*|obg|brigad[oa]|valeu|vlw|ok|okay|blz|beleza|show|top|perfeito|certo|entendi|tmj|combinado|tudo bem|ta bom|ta otimo|joia)$/.test(normalized) ||
    /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\s]+$/u.test(text.trim())
  );
}

/** Resposta que promete atendente (inclui textos escritos pela loja): marca a transferência de verdade. */
const PROMISES_HUMAN =
  /\b(?:vou|vamos|irei|iremos)\s+(?:te\s+|lhe\s+)?(?:passar|transferir|encaminhar)\b|\b(?:passar|transferir|encaminhar)\s+(?:voce\s+|vc\s+|seu atendimento\s+|a conversa\s+)?(?:para|pra|pro)\s+(?:um\s+|uma\s+|o\s+|a\s+|nosso\s+|nossa\s+)?(?:atendente|vendedor|vendedora|equipe)\b/;

const EMPTY_CART_REPLY =
  "Seu carrinho está vazio ainda. Me diga qual peça você quer que eu te ajudo a montar o pedido.";

const NOTHING_TO_ADD_REPLY =
  "Me diga qual peça você procura (ex: \"tela do iPhone 11\") que eu vejo se temos e coloco no carrinho 🙂";

const NOTHING_TO_CANCEL_REPLY = "Não tem nada pra cancelar no momento 🙂";

// Botões de resposta rápida do WhatsApp (máx. 3 por mensagem, título até 20
// caracteres). O `id` volta no webhook quando o cliente toca e é tratado como
// se ele tivesse digitado esse texto — por isso é uma frase que o NLU entende.
const ADD_TO_CART_BUTTON: WhatsAppButton = { id: "adicionar ao carrinho", label: "🛒 Adicionar" };
const CHECKOUT_BUTTON: WhatsAppButton = { id: "finalizar carrinho", label: "Finalizar carrinho" };
const HUMAN_BUTTON: WhatsAppButton = { id: "atendente", label: "Falar c/ atendente" };

type ResolvedReply = {
  reply: string;
  context: ConversationContext;
  /** true = conversa vai para a fila "Aguardando atendente" e a Donna para de responder. */
  handoff?: boolean;
  buttons?: WhatsAppButton[];
  /** Foto da peça (Produto → "URL da imagem"), enviada antes do texto. */
  image?: { url: string; caption: string };
  /** Mensagens enviadas logo depois da resposta (ex.: o Pix copia e cola, sozinho, para o cliente copiar). */
  followUps?: string[];
};

/** Pedido do contexto ainda aguardando pagamento? (pode ter sido pago/cancelado pelo atendente no painel) */
async function isOrderStillPending(storeId: string, orderId: string): Promise<boolean> {
  const order = await db.order.findFirst({ where: { id: orderId, storeId }, select: { status: true } });
  return order?.status === "PENDING";
}

async function addLastProductToCart(storeId: string, context: ConversationContext, showStock: boolean): Promise<ResolvedReply> {
  const lastProduct = context.lastProduct!;
  const fresh = await getProduct(storeId, lastProduct.id);
  if (!fresh || fresh.stockQuantity <= 0) {
    return {
      reply: showStock
        ? "Poxa, essa peça acabou de ficar sem estoque 😕 Quer ver outra opção?"
        : "Poxa, essa peça não está mais disponível 😕 Quer ver outra opção?",
      context: { ...context, lastProduct: undefined },
    };
  }

  const quantity = Math.min(lastProduct.quantity, fresh.stockQuantity);
  const cart = addToCart(context.cart ?? [], {
    productId: fresh.id,
    name: fresh.name,
    categoryName: fresh.categoryName,
    unitPrice: fresh.price,
    quantity,
  });

  return {
    reply: `✅ Adicionado ao carrinho!\n${buildCartReply(cart)}`,
    context: { ...context, cart, lastProduct: undefined },
    buttons: [CHECKOUT_BUTTON],
  };
}

/** Resposta de uma peça específica (achada pela busca ou escolhida pelo número da lista). */
function offerProduct(
  store: { showStockQuantity: boolean },
  context: ConversationContext,
  product: SerializedProduct,
  quantity: number
): ResolvedReply {
  const reply = buildProductReply(product, quantity, store.showStockQuantity);
  const offeredQuantity = Math.min(quantity, product.stockQuantity);
  // Estoque escondido e pedido maior que o estoque: não oferece "Adicionar" com
  // menos unidades (o carrinho revelaria a quantidade) — passa para um atendente.
  const canOffer = product.stockQuantity > 0 && (store.showStockQuantity || product.stockQuantity >= quantity);
  const lastProduct = canOffer ? { id: product.id, name: product.name, quantity: offeredQuantity } : undefined;

  const image =
    lastProduct && product.imageUrl
      ? { url: product.imageUrl, caption: `${product.name} — ${currency.format(product.price)}` }
      : undefined;

  return {
    reply,
    context: { ...context, lastProduct, lastOptions: undefined, lastPartWords: undefined },
    buttons: [lastProduct ? ADD_TO_CART_BUTTON : HUMAN_BUTTON],
    image,
  };
}

/** "Me manda o pix": Pix do pedido pendente (com valor), senão a chave da loja; sem Pix, atendente. */
async function pixRequestReply(store: StorePixConfig, storeId: string, context: ConversationContext): Promise<ResolvedReply> {
  if (context.pendingOrderId) {
    const pending = await findPendingOrderPix(context.pendingOrderId);
    if (pending) {
      return {
        reply: [
          `Claro! Aqui está o Pix do seu pedido #${shortOrderId(context.pendingOrderId)} — ${currency.format(pending.amount)} 💠`,
          pending.qrImageUrl ? "Leia o QR Code acima ou copie o código logo abaixo 👇" : "Copie o código logo abaixo e cole no app do seu banco 👇",
          "Depois de pagar, manda o comprovante aqui 🙂",
        ].join("\n"),
        image: pending.qrImageUrl ? { url: pending.qrImageUrl, caption: `QR Code Pix — ${currency.format(pending.amount)}` } : undefined,
        followUps: [pending.copyPasteCode],
        context,
      };
    }
  }

  if (!storeHasPix(store)) {
    return {
      reply: "O pagamento é combinado com um atendente 🙂 Vou te passar para ele, só um instante 🙋‍♀️",
      context,
      handoff: true,
    };
  }

  const qrUrl = storePixQrUrl(storeId);
  return {
    reply: [
      `Claro! Nossa chave Pix (${pixKeyTypeLabel(store).toLowerCase()}) vai logo abaixo 👇`,
      `Recebedor: ${store.pixMerchantName}`,
      qrUrl ? "Se preferir, é só ler o QR Code acima e digitar o valor no app do banco." : "",
      "Depois de pagar, manda o comprovante aqui 🙂",
    ]
      .filter(Boolean)
      .join("\n"),
    image: qrUrl ? { url: qrUrl, caption: `Pix — ${store.pixMerchantName}` } : undefined,
    followUps: [store.pixKey!],
    context,
  };
}

const DELIVERY_PATTERNS = [
  /\bentreg(?:a|as|am|ar|ou|ue|uem|ando|ador|adora)\b/,
  /\bfretes?\b/,
  /\bmotoboy\b/,
  /\bmoto ?taxi\b/,
  /\bdelivery\b/,
  /\bcorreios?\b/,
  /\bsedex\b/,
  /\b(?:retirar|retiro|buscar|pegar)\s+(?:a\s+peca\s+)?(?:na|ai na|ai|aqui na)\s+loja\b/,
  /\bposso\s+(?:retirar|buscar|pegar)\b/,
  /\b(?:envia|enviam|envio|manda|mandam)\s+(?:pra|para)\s+(?:ca|outra cidade|minha casa|o endereco|meu endereco)\b/,
];

/** Cliente perguntou de entrega, frete ou retirada ("tem como entregar?", "vocês entregam?"). */
function isDeliveryRequest(text: string): boolean {
  const normalized = normalizeText(text);
  return DELIVERY_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Número de opção dentro de uma mensagem maior: "Tem como entregar uma\n2",
 * "entrega a 2?". Só vale número de 1 até o tamanho da lista.
 */
function findOptionChoice(text: string, optionCount: number): number | null {
  for (const line of text.split(/\r?\n/)) {
    const choice = parseOptionChoice(line, optionCount);
    if (choice !== null) return choice;
  }
  const match = normalizeText(text).match(/\b(?:a|o|opcao|numero|n)\s+([1-9])\b/);
  if (match) {
    const index = Number(match[1]) - 1;
    if (index < optionCount) return index;
  }
  return null;
}

const DELIVERY_FALLBACK = "Sobre a entrega, vou te passar para um atendente que já te explica certinho 🙋‍♀️";

/** Pergunta de entrega: texto da loja (Configurações) ou atendente. Se veio junto o número da opção, separa a peça também. */
async function deliveryReply(
  store: { showStockQuantity: boolean; deliveryMessage: string | null },
  storeId: string,
  context: ConversationContext,
  rawText: string
): Promise<ResolvedReply> {
  const deliveryText = store.deliveryMessage?.trim() || null;

  if (context.lastOptions?.length) {
    const choice = findOptionChoice(rawText, context.lastOptions.length);
    const productId = choice !== null ? context.lastOptions[choice] : "";
    const product = productId ? await getProduct(storeId, productId) : null;
    if (product?.active) {
      const offer = offerProduct(store, context, product, 1);
      return {
        ...offer,
        // Sem o "toque em Adicionar": quem fecha agora é o atendente.
        reply: `${offer.reply
          .split("\n")
          .filter((line) => !line.includes('"Adicionar"'))
          .join("\n")}\n\n${deliveryText ? `${deliveryText}\n` : ""}Sobre a entrega, vou te passar para um atendente que já confirma tudo com você 🙋‍♀️`,
        buttons: undefined,
        handoff: true,
      };
    }
  }

  // Entrega/frete sempre vai para um atendente de verdade (endereço, valor, prazo).
  if (deliveryText) {
    return { reply: `${deliveryText}\n\nVou te passar para um atendente para combinar os detalhes 🙋‍♀️`, context, handoff: true };
  }
  return { reply: DELIVERY_FALLBACK, context, handoff: true };
}

/** "+" é Plus ("Note 12 Pro+", "S8+"): sem isso a limpeza do texto apaga o sinal. */
function expandPlus(text: string): string {
  return text.replace(/([A-Za-z0-9])\s*\+(?=[^A-Za-z0-9]|$)/g, "$1 plus");
}

const MAX_LIST_ITEMS = 9;

/**
 * Cliente mandou várias peças numa mensagem, uma por linha. Responde item por
 * item (numerado) em vez de buscar a mensagem inteira — que dava "não temos".
 * Linhas sem peça ("Bom dia!", "Tem", "Pode me passar o valor?") são puladas.
 * Devolve null quando não é uma lista (menos de 2 linhas com peça).
 */
async function multiItemReply(
  store: { showStockQuantity: boolean; notFoundMessage: string },
  storeId: string,
  context: ConversationContext,
  rawText: string
): Promise<ResolvedReply | null> {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  const ai = getAiProvider();
  const items: { line: string; result: Awaited<ReturnType<typeof searchProduct>> }[] = [];
  for (const line of lines) {
    const parsed = await ai.parseMessage(expandPlus(line));
    if (parsed.intent !== "product_query" || parsed.productQuery.trim().length < 2) continue;
    const result = await searchProduct(storeId, parsed.productQuery);
    if (result.kind === "unclear") continue;
    items.push({ line, result });
    if (items.length >= MAX_LIST_ITEMS) break;
  }
  if (items.length < 2) return null;

  const out = ["Vamos lá! 🙂"];
  // Posição na lista → produto (vazio quando a linha não deu uma peça só), para "2" escolher o item.
  const optionIds: string[] = [];
  let anyFound = false;
  let anyMissing = false;
  items.forEach(({ line, result }, index) => {
    const number = NUMBER_EMOJI[index] ?? `${index + 1}.`;
    if (result.kind === "found") {
      anyFound = true;
      optionIds.push(result.product.id);
      out.push(optionLine(result.product, index, store.showStockQuantity));
      return;
    }
    optionIds.push("");
    if (result.kind === "ambiguous") {
      const prefix = "temos";
      const names = result.options
        .slice(0, 3)
        .map((option) => `${option.name} (${option.stockQuantity > 0 ? currency.format(option.price) : "indisponível"})`)
        .join("; ");
      out.push(`${number} ${line}: ${prefix} ${names}`);
      return;
    }
    if (result.kind === "need_model") {
      out.push(`${number} ${line}: para qual aparelho?`);
      return;
    }
    anyMissing = true;
    out.push(`${number} ${line}: não temos no momento 😕`);
  });

  if (!anyFound && items.every(({ result }) => result.kind === "not_found")) {
    return { reply: store.notFoundMessage, context, handoff: true };
  }

  if (anyFound) out.push("Para levar, responda com o número do item 🙂 Para os outros, me diga o modelo certinho.");
  else out.push("Me diga o modelo certinho de cada um que eu confiro 🙂");
  if (anyMissing) out.push("Os que não temos, vou passar pra um atendente verificar pra você 🙋‍♀️");

  return {
    reply: out.join("\n"),
    context: { ...context, lastProduct: undefined, lastOptions: optionIds, lastPartWords: undefined },
    buttons: undefined,
    handoff: anyMissing,
  };
}

async function resolveReply(
  store: { welcomeMessage: string; showStockQuantity: boolean; notFoundMessage: string; deliveryMessage: string | null } & StorePixConfig,
  storeId: string,
  customerId: string,
  conversationContext: Prisma.JsonValue,
  parsed: ParsedMessage,
  rawText: string
): Promise<ResolvedReply> {
  const context = readContext(conversationContext);

  if (MEDIA_MARKER.test(rawText.trim())) {
    return { reply: MEDIA_REPLY, context };
  }

  // "obrigado", "ok"... sem peça oferecida nem pedido em aberto: só agradece.
  if (!context.lastProduct && !context.pendingOrderId && isAcknowledgement(rawText)) {
    return { reply: THANKS_REPLY, context };
  }

  if (isPixRequest(rawText)) {
    return pixRequestReply(store, storeId, context);
  }

  if (isDeliveryRequest(rawText)) {
    return deliveryReply(store, storeId, context, rawText);
  }

  // Lista de peças, uma por linha ("Frontal iPhone 6s Plus / Frontal a22 4g / Bateria g22")
  const multi = await multiItemReply(store, storeId, context, rawText);
  if (multi) return multi;

  // Respondeu a lista numerada ("2", "a segunda")? Antes do NLU decidir a
  // intenção — sozinho, "2" pareceria saudação.
  if (context.lastOptions?.length) {
    const choice = parseOptionChoice(rawText, context.lastOptions.length);
    if (choice !== null) {
      const product = await getProduct(storeId, context.lastOptions[choice]);
      if (product?.active) return offerProduct(store, context, product, 1);
    }
  }

  if (parsed.intent === "human_handoff") {
    return { reply: HUMAN_HANDOFF_REPLY, context, handoff: true };
  }

  if (parsed.intent === "cancel") {
    if (context.pendingOrderId) {
      await cancelOrder(storeId, context.pendingOrderId);
      return {
        reply: "Seu pedido foi cancelado. Se quiser começar de novo é só me chamar 🙂",
        context: { ...context, pendingOrderId: undefined, cart: undefined, lastProduct: undefined },
      };
    }
    if (context.cart && context.cart.length > 0) {
      return {
        reply: "Cancelei seu carrinho. Bora começar de novo? 🙂",
        context: { ...context, cart: undefined, lastProduct: undefined },
      };
    }
    return { reply: NOTHING_TO_CANCEL_REPLY, context };
  }

  if (parsed.intent === "add_to_cart") {
    if (context.lastProduct) return addLastProductToCart(storeId, context, store.showStockQuantity);
    return { reply: NOTHING_TO_ADD_REPLY, context };
  }

  if (parsed.intent === "view_cart") {
    const cart = context.cart ?? [];
    if (cart.length === 0) return { reply: EMPTY_CART_REPLY, context };
    return { reply: buildCartReply(cart), context, buttons: [CHECKOUT_BUTTON] };
  }

  if (parsed.intent === "checkout") {
    const cart = context.cart ?? [];

    if (context.pendingOrderId && cart.length === 0) {
      if (await isOrderStillPending(storeId, context.pendingOrderId)) {
        return { reply: buildPendingOrderHandoffReply(context.pendingOrderId), context, handoff: true };
      }
      return { reply: EMPTY_CART_REPLY, context: { ...context, pendingOrderId: undefined } };
    }

    if (cart.length === 0) {
      return { reply: EMPTY_CART_REPLY, context };
    }

    const { order, errors } = await createOrderFromCart(
      storeId,
      customerId,
      cart.map((item) => ({ productId: item.productId, quantity: item.quantity }))
    );

    if (errors.length > 0 || !order) {
      if (!store.showStockQuantity) {
        // Sem falar de estoque: um atendente confirma os itens com o cliente.
        const lines = ["Preciso confirmar alguns itens do seu pedido com a loja:"];
        for (const error of errors) lines.push(`• ${error.productName}`);
        lines.push("Quer falar com um atendente?");
        return { reply: lines.join("\n"), context, buttons: [HUMAN_BUTTON] };
      }
      const lines = ["Ops, o estoque de alguns itens mudou enquanto você decidia:"];
      for (const error of errors) {
        lines.push(`${error.productName}: pedimos ${error.requestedQuantity}, mas agora só tem ${error.availableQuantity} disponível.`);
      }
      lines.push("Quer ajustar e tentar de novo?");
      return { reply: lines.join("\n"), context };
    }

    const total = Number(order.total);
    if (storeHasPix(store)) {
      const pix = await createStaticPixPayment(store, order.id, total);
      if (pix) {
        return {
          reply: buildPixCheckoutReply(cart, order.id, total, pix.qrImageUrl !== null),
          image: pix.qrImageUrl ? { url: pix.qrImageUrl, caption: `QR Code Pix — ${currency.format(total)}` } : undefined,
          followUps: [pix.copyPasteCode],
          context: { ...context, cart: undefined, lastProduct: undefined, pendingOrderId: order.id },
          handoff: true,
        };
      }
    }

    const reply = buildCheckoutHandoffReply(cart, order.id, total);
    return {
      reply,
      context: { ...context, cart: undefined, lastProduct: undefined, pendingOrderId: order.id },
      handoff: true,
    };
  }

  if (parsed.intent === "greeting") {
    return { reply: store.welcomeMessage, context };
  }

  if (parsed.intent === "affirmative") {
    // "sim" depois de uma peça oferecida continua funcionando como "adicionar ao carrinho".
    if (context.lastProduct) return addLastProductToCart(storeId, context, store.showStockQuantity);

    if (context.pendingOrderId) {
      if (await isOrderStillPending(storeId, context.pendingOrderId)) {
        return { reply: buildPendingOrderHandoffReply(context.pendingOrderId), context, handoff: true };
      }
      return { reply: FALLBACK_REPLY, context: { ...context, pendingOrderId: undefined }, handoff: true };
    }

    return { reply: FALLBACK_REPLY, context, handoff: true };
  }

  if (parsed.intent === "product_query") {
    const query = parsed.productQuery.trim();

    const searchText = query.length >= 2 ? query : context.lastProduct?.name;

    // Acabou de listar opções? "sem aro", "a do 12", "a original" escolhe entre
    // elas. Se nada delas servir, é um pedido novo e busca no catálogo todo.
    let result: Awaited<ReturnType<typeof searchProduct>> = { kind: "not_found" };
    if (searchText && context.lastOptions?.length) {
      result = await searchProductAmong(storeId, context.lastOptions, searchText);
    }
    // "Tem essa bateria?" → "Redmi 13C": a 2ª mensagem só tem o aparelho;
    // junta com o tipo de peça que o cliente já tinha dito.
    const saidPartType = searchText ? partTypeWords(searchText).length > 0 : false;
    if (result.kind === "not_found" && searchText && !saidPartType && context.lastPartWords?.length) {
      const withPart = await searchProduct(storeId, `${context.lastPartWords.join(" ")} ${searchText}`);
      if (withPart.kind !== "not_found" && withPart.kind !== "unclear") result = withPart;
    }
    if (result.kind === "not_found" && searchText) {
      result = await searchProduct(storeId, searchText);
    }
    const partWordsNow = searchText && saidPartType ? partTypeWords(searchText) : context.lastPartWords;

    if (result.kind === "unclear") {
      return { reply: FALLBACK_REPLY, context, handoff: true };
    }

    if (result.kind === "need_model") {
      return {
        reply: needModelReply(result.partWords),
        context: { ...context, lastProduct: undefined, lastOptions: undefined, lastPartWords: result.partWords },
      };
    }

    if (result.kind === "not_found") {
      // Não temos a peça: avisa e passa para a fila de atendimento.
      return {
        reply: store.notFoundMessage,
        context: { ...context, lastProduct: undefined, lastOptions: undefined, lastPartWords: undefined },
        handoff: true,
      };
    }

    if (result.kind === "ambiguous") {
      return {
        reply: buildAmbiguousReply(result.options, store.showStockQuantity),
        context: {
          ...context,
          lastProduct: undefined,
          lastOptions: result.options.map((option) => option.id),
          lastPartWords: partWordsNow,
        },
      };
    }

    return offerProduct(store, context, result.product, parsed.quantity);
  }

  return { reply: FALLBACK_REPLY, context, handoff: true };
}

// Corpo de mensagem interativa da Meta aceita no máximo 1024 caracteres.
const INTERACTIVE_BODY_LIMIT = 1024;

/** Texto salvo no histórico: a resposta + os botões oferecidos, pro atendente ver o que o cliente recebeu. */
function withButtonLabels(reply: string, buttons: WhatsAppButton[]): string {
  return `${reply}\n${buttons.map((button) => `[${button.label}]`).join(" ")}`;
}

// Tarefa 6 do plano: depois desse tempo sem ninguém da loja responder, a
// Donna volta a atender quando o cliente escrever de novo. (Ela não manda
// mensagem sozinha no exato minuto — isso exigiria um cron frequente, que o
// plano grátis da Vercel não tem.)
const HUMAN_HANDOFF_TIMEOUT_MS = 2 * 60 * 60 * 1000;

const RESUMED_AFTER_TIMEOUT_PREFIX = "Desculpe a demora 🙏 Nossa equipe não conseguiu te responder ainda, então eu sigo te ajudando por aqui.";

/**
 * Conversa fora do bot e sem resposta da loja há mais de 2h? Vale para
 * "Aguardando atendente" (ninguém assumiu) e para a pausa automática da
 * Coexistência (lojista respondeu pelo celular e sumiu). Quando um atendente
 * assumiu pelo painel (assignedUserId), a conversa é dele até encerrar.
 */
async function isHumanHandoffAbandoned(conversation: { id: string; status: string; assignedUserId: string | null }) {
  if (conversation.status === "HUMAN" && conversation.assignedUserId) return false;

  const lastStoreMessage = await db.message.findFirst({
    // Resposta automática do WhatsApp Business não conta como a loja atendendo.
    where: { conversationId: conversation.id, direction: "OUT", NOT: { content: { startsWith: AUTO_PHONE_PREFIX } } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (!lastStoreMessage) return false;
  return Date.now() - lastStoreMessage.createdAt.getTime() > HUMAN_HANDOFF_TIMEOUT_MS;
}

// Depois desse tempo sem mensagem, carrinho e listas da conversa anterior são esquecidos.
const CONTEXT_TTL_MS = 12 * 60 * 60 * 1000;

function isConversationStale(lastMessageAt: Date): boolean {
  return Date.now() - lastMessageAt.getTime() > CONTEXT_TTL_MS;
}

/** Mantém só o pedido aguardando pagamento (ele existe de verdade); o resto recomeça. */
function freshContext(context: ConversationContext): Prisma.JsonValue {
  return (context.pendingOrderId ? { pendingOrderId: context.pendingOrderId } : {}) as Prisma.JsonValue;
}

export async function handleIncomingMessage(storeId: string, phone: string, text: string, name?: string) {
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId } });
  const customer = await getOrCreateCustomer(storeId, phone, name);
  const conversation = await getOrCreateConversation(storeId, customer.id);

  await saveMessage(conversation.id, "IN", text);

  if (!isStoreOperational(store)) {
    // Loja pendente de aprovação, suspensa ou com assinatura vencida — a
    // mensagem fica registrada (o dono vê o histórico quando reativar),
    // mas a Donna não responde.
    await db.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
    return { reply: null, conversationId: conversation.id, status: conversation.status };
  }

  if (store.botPaused) {
    // Donna pausada pela loja (Configurações): a mensagem fica no Atendimento
    // para a equipe responder, mas a Donna não manda nada.
    await db.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
    return { reply: null, conversationId: conversation.id, status: conversation.status };
  }

  if (store.replyOnlySavedContacts && !(await isSavedContact(storeId, phone))) {
    // Loja escolheu "responder só contatos salvos": número fora da lista fica
    // no Atendimento para a equipe, sem resposta automática.
    await db.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
    return { reply: null, conversationId: conversation.id, status: conversation.status };
  }

  let resumedAfterTimeout = false;
  if (conversation.status !== "BOT") {
    if (!(await isHumanHandoffAbandoned(conversation))) {
      await db.conversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: new Date() },
      });
      return { reply: null, conversationId: conversation.id, status: conversation.status };
    }
    // Ninguém da loja respondeu a tempo: a Donna volta a atender esse cliente.
    await db.conversation.update({ where: { id: conversation.id }, data: { status: "BOT", assignedUserId: null } });
    conversation.status = "BOT";
    resumedAfterTimeout = true;
  }

  const ai = getAiProvider();
  const parsed = await ai.parseMessage(expandPlus(text));

  // Cliente voltando depois de muito tempo: começa do zero. Sem isso uma peça
  // que ficou no carrinho de dias atrás entrava junto no pedido novo.
  const contextForReply = isConversationStale(conversation.lastMessageAt)
    ? freshContext(readContext(conversation.context))
    : conversation.context;
  const resolved = await resolveReply(store, storeId, customer.id, contextForReply, parsed, text);
  const { context, buttons, image, followUps } = resolved;
  // Rede de segurança: falou que vai passar para um atendente → passa mesmo.
  const handoff = resolved.handoff || PROMISES_HUMAN.test(normalizeText(resolved.reply));
  const reply = resumedAfterTimeout ? `${RESUMED_AFTER_TIMEOUT_PREFIX}\n\n${resolved.reply}` : resolved.reply;

  const imageMessageId = image ? await saveMessage(conversation.id, "OUT", `📷 ${image.caption}\n${image.url}`, "IMAGE") : null;
  const replyMessageId = buttons?.length
    ? await saveMessage(conversation.id, "OUT", withButtonLabels(reply, buttons), "BUTTONS")
    : await saveMessage(conversation.id, "OUT", reply);
  const followUpMessageIds: string[] = [];
  for (const followUp of followUps ?? []) followUpMessageIds.push(await saveMessage(conversation.id, "OUT", followUp));

  const newStatus = handoff ? "WAITING_HUMAN" : conversation.status;
  await db.conversation.update({
    where: { id: conversation.id },
    data: { context: context as Prisma.InputJsonValue, lastMessageAt: new Date(), status: newStatus },
  });

  const whatsapp = getWhatsAppProviderFor(resolveStoreWhatsAppConfig(store));
  // Foto com link quebrado/privado não impede a resposta em texto (cada envio é registrado à parte).
  if (image && imageMessageId) await deliver(imageMessageId, () => whatsapp.sendImage(phone, image.url, image.caption));
  if (!buttons?.length) {
    await deliver(replyMessageId, () => whatsapp.sendText(phone, reply));
  } else if (reply.length <= INTERACTIVE_BODY_LIMIT) {
    await deliver(replyMessageId, () => whatsapp.sendButtons(phone, reply, buttons));
  } else {
    // Carrinho muito grande pra caber no corpo dos botões: manda o texto
    // inteiro e os botões numa mensagem curta logo depois.
    await deliver(replyMessageId, async () => {
      const id = await whatsapp.sendText(phone, reply);
      await whatsapp.sendButtons(phone, "Escolha uma opção 👇", buttons);
      return id;
    });
  }
  for (const [index, followUp] of (followUps ?? []).entries()) {
    await deliver(followUpMessageIds[index], () => whatsapp.sendText(phone, followUp));
  }

  return { reply, conversationId: conversation.id, status: newStatus };
}

/**
 * Coexistência: o lojista respondeu o cliente pelo app WhatsApp Business no
 * celular (webhook `smb_message_echoes`). A conversa passa a ser HUMANA — a
 * Donna fica em silêncio com esse cliente, como se o atendente tivesse
 * clicado em "Assumir atendimento" no painel, até alguém encerrar o
 * atendimento. Se o lojista puxou conversa com um cliente novo, ela já nasce
 * humana, pra Donna não se intrometer quando o cliente responder.
 */
// Mensagem do "celular da loja" que chega logo depois da do cliente não foi
// digitada por ninguém: é resposta automática do WhatsApp Business.
const AUTO_REPLY_WINDOW_MS = 15 * 1000;
const PHONE_PREFIX = "📱 ";
const AUTO_PHONE_PREFIX = "📱 (automática) ";

/**
 * Mensagem de saudação/ausência do app WhatsApp Business também chega como
 * "echo", igual a uma resposta do lojista. Sem isso a Donna pausava a
 * conversa toda vez que a mensagem automática da loja disparava. A Meta não
 * diz se foi automática, então: chegou poucos segundos depois do cliente, ou
 * a loja já mandou exatamente esse texto pelo celular para outro cliente.
 */
async function isAutomaticPhoneMessage(storeId: string, conversationId: string, text: string): Promise<boolean> {
  const lastIncoming = await db.message.findFirst({
    where: { conversationId, direction: "IN" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (lastIncoming && Date.now() - lastIncoming.createdAt.getTime() < AUTO_REPLY_WINDOW_MS) return true;

  const sameTextElsewhere = await db.message.findFirst({
    where: {
      direction: "OUT",
      content: { in: [`${PHONE_PREFIX}${text}`, `${AUTO_PHONE_PREFIX}${text}`] },
      conversation: { storeId, id: { not: conversationId } },
    },
    select: { id: true },
  });
  return sameTextElsewhere !== null;
}

export async function handleOwnerReplyFromPhone(storeId: string, customerPhone: string, text: string) {
  const customer = await getOrCreateCustomer(storeId, customerPhone);
  const conversation = await getOrCreateConversation(storeId, customer.id);

  if (await isAutomaticPhoneMessage(storeId, conversation.id, text)) {
    await saveMessage(conversation.id, "OUT", `${AUTO_PHONE_PREFIX}${text}`);
    return { conversationId: conversation.id, pausedBot: false };
  }

  await saveMessage(conversation.id, "OUT", `${PHONE_PREFIX}${text}`);
  await db.conversation.update({
    where: { id: conversation.id },
    data: { status: "HUMAN", lastMessageAt: new Date() },
  });

  return { conversationId: conversation.id, pausedBot: conversation.status !== "HUMAN" };
}

// ---------------------------------------------------------------------------
// PAINEL ADMIN — ATENDIMENTO HUMANO
// ---------------------------------------------------------------------------

export type ConversationStatusFilter = "all" | "BOT" | "WAITING_HUMAN" | "HUMAN";

export async function listConversations(storeId: string, statusFilter: ConversationStatusFilter = "all") {
  return db.conversation.findMany({
    where: { storeId, ...(statusFilter !== "all" ? { status: statusFilter } : {}) },
    include: {
      customer: true,
      assignedUser: true,
      messages: { orderBy: { createdAt: "desc" }, take: 1 },
    },
    orderBy: { lastMessageAt: "desc" },
  });
}

export async function getConversationById(storeId: string, id: string) {
  return db.conversation.findFirst({
    where: { id, storeId },
    include: {
      customer: true,
      assignedUser: true,
      messages: { orderBy: { createdAt: "asc" } },
    },
  });
}

/** Atendente assume a conversa: bot para de responder, conversa some da fila de espera. */
export async function assignConversation(storeId: string, id: string, userId: string) {
  const existing = await db.conversation.findFirst({ where: { id, storeId } });
  if (!existing) return null;

  return db.conversation.update({
    where: { id },
    data: { status: "HUMAN", assignedUserId: userId, lastMessageAt: new Date() },
  });
}

/**
 * Apaga a conversa e as mensagens dela (só da loja logada). Cliente e pedidos
 * continuam; se o cliente escrever de novo, começa uma conversa nova.
 */
export async function deleteConversation(storeId: string, id: string): Promise<boolean> {
  const { count } = await db.conversation.deleteMany({ where: { id, storeId } });
  return count > 0;
}

/** Atendente encerra o atendimento: conversa volta a ser respondida pelo bot. */
export async function closeConversation(storeId: string, id: string) {
  const existing = await db.conversation.findFirst({ where: { id, storeId } });
  if (!existing) return null;

  return db.conversation.update({
    where: { id },
    data: { status: "BOT", assignedUserId: null },
  });
}

/** Mensagem enviada pelo atendente humano (não passa pela IA nem pelo services/stock). */
export async function sendAgentMessage(storeId: string, id: string, text: string) {
  const conversation = await db.conversation.findFirst({ where: { id, storeId }, include: { customer: true } });
  if (!conversation) return null;

  const messageId = await saveMessage(conversation.id, "OUT", text);
  await db.conversation.update({ where: { id }, data: { lastMessageAt: new Date() } });

  const store = await db.store.findUniqueOrThrow({ where: { id: storeId } });
  const whatsapp = getWhatsAppProviderFor(resolveStoreWhatsAppConfig(store));
  const sent = await deliver(messageId, () => whatsapp.sendText(conversation.customer.whatsappPhone, text));
  if (!sent) {
    const failed = await db.message.findUnique({ where: { id: messageId }, select: { deliveryError: true } });
    throw new WhatsAppSendError(failed?.deliveryError ?? "Erro ao enviar pelo WhatsApp");
  }

  return true;
}

export async function getConversationHistory(storeId: string, phone: string) {
  const customer = await db.customer.findUnique({
    where: { storeId_whatsappPhone: { storeId, whatsappPhone: phone } },
  });
  if (!customer) return [];

  const conversation = await db.conversation.findFirst({
    where: { storeId, customerId: customer.id },
    orderBy: { lastMessageAt: "desc" },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });

  return conversation?.messages ?? [];
}
