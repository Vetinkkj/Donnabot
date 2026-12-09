import { WhatsAppSendError, type WhatsAppButton, type WhatsAppProvider } from "./provider";
import { META_GRAPH_URL } from "@/lib/meta";

/**
 * Provider real para a WhatsApp Business Cloud API (Meta). Não usa scraping
 * nem automação não-oficial — apenas a API HTTP documentada pela Meta.
 *
 * Validado em produção com o número de teste da Meta (texto e botões de
 * resposta rápida).
 */

export type MetaProviderConfig = {
  token: string;
  phoneNumberId: string;
};

/**
 * Motivo em português para os erros mais comuns da Meta (envio recusado na hora
 * ou falha de entrega avisada depois pelo webhook de status).
 */
export function describeMetaError(code: number | undefined, message: string | undefined, details?: string): string {
  const reasons: Record<number, string> = {
    190: "Acesso da Meta vencido ou inválido. Reconecte o WhatsApp em Configurações → WhatsApp.",
    10: "A Donna perdeu a permissão de enviar por este número. Reconecte o WhatsApp em Configurações.",
    200: "A Donna perdeu a permissão de enviar por este número. Reconecte o WhatsApp em Configurações.",
    368: "Número bloqueado temporariamente pela Meta por violação de política.",
    131031: "Conta do WhatsApp Business bloqueada pela Meta.",
    131042: "Problema de pagamento na conta da Meta (WhatsApp Business).",
    131047: "Passaram mais de 24h desde a última mensagem do cliente; a Meta só permite responder dentro desse prazo.",
    131026: "Não foi possível entregar: o número pode não ter WhatsApp, estar com o app desatualizado ou ter bloqueado a loja.",
    131049: "A Meta não entregou para não sobrecarregar o cliente (limite de mensagens por pessoa).",
    131056: "Muitas mensagens seguidas para o mesmo cliente; a Meta pediu para esperar um pouco.",
    130429: "Limite de envios por segundo da Meta atingido.",
    80007: "Limite de envios da conta da Meta atingido.",
    131000: "Erro temporário no WhatsApp. Tente de novo em alguns minutos.",
    131016: "WhatsApp fora do ar no momento. Tente de novo em alguns minutos.",
    133010: "O número da loja não está registrado na API do WhatsApp.",
  };
  const known = code !== undefined ? reasons[code] : undefined;
  if (known) return known;
  const text = details || message || "erro desconhecido";
  return `Meta recusou o envio: ${text}${code !== undefined ? ` (código ${code})` : ""}`;
}

async function callGraphApi(config: MetaProviderConfig, body: Record<string, unknown>): Promise<string | undefined> {
  const response = await fetch(`${META_GRAPH_URL}/${config.phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.token}`,
    },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
  });

  const raw = await response.text();
  if (!response.ok) {
    console.error(`[meta-provider] Meta WhatsApp API respondeu ${response.status}: ${raw}`);
    let error: { code?: number; message?: string; error_data?: { details?: string } } | undefined;
    try {
      error = JSON.parse(raw).error;
    } catch {
      error = undefined;
    }
    throw new WhatsAppSendError(describeMetaError(error?.code, error?.message ?? `HTTP ${response.status}`, error?.error_data?.details));
  }
  try {
    return (JSON.parse(raw) as { messages?: { id?: string }[] }).messages?.[0]?.id;
  } catch {
    return undefined;
  }
}

/** Cria um provider configurado com o token/phoneNumberId de uma loja específica. */
export function createMetaWhatsAppProvider(config: MetaProviderConfig): WhatsAppProvider {
  return {
    async sendText(to, text) {
      return callGraphApi(config, { to, type: "text", text: { body: text } });
    },

    async sendButtons(to, text, buttons: WhatsAppButton[]) {
      // A API da Meta permite no máximo 3 botões de resposta rápida por mensagem.
      return callGraphApi(config, {
        to,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text },
          action: {
            buttons: buttons.slice(0, 3).map((button) => ({
              type: "reply",
              reply: { id: button.id, title: button.label.slice(0, 20) },
            })),
          },
        },
      });
    },

    async sendImage(to, imageUrl, caption) {
      if (imageUrl.startsWith("data:")) {
        console.warn("[meta-provider] imagem em data: URI não pode ser enviada (precisa de URL pública) — pulando imagem");
        return undefined;
      }
      return callGraphApi(config, { to, type: "image", image: { link: imageUrl, caption } });
    },
  };
}

/** Provider usando as variáveis de ambiente globais (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID). */
export const metaWhatsAppProvider: WhatsAppProvider = {
  async sendText(...args) {
    return resolveFromEnv().sendText(...args);
  },
  async sendButtons(...args) {
    return resolveFromEnv().sendButtons(...args);
  },
  async sendImage(...args) {
    return resolveFromEnv().sendImage(...args);
  },
};

function resolveFromEnv(): WhatsAppProvider {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    throw new Error("WHATSAPP_TOKEN/WHATSAPP_PHONE_NUMBER_ID não configurados");
  }
  return createMetaWhatsAppProvider({ token, phoneNumberId });
}
