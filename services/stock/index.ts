import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { normalizedTokens } from "@/lib/text";
import type { ProductInput, ProductUpdateInput } from "@/lib/validations/product";

export type StockStatus = "in_stock" | "low_stock" | "out_of_stock";

export function getStockStatus(quantity: number, minStock: number): StockStatus {
  if (quantity <= 0) return "out_of_stock";
  if (quantity <= minStock) return "low_stock";
  return "in_stock";
}

type ProductWithCategory = Prisma.ProductGetPayload<{ include: { category: true } }>;

export type SerializedProduct = ReturnType<typeof serializeProduct>;

function serializeProduct(product: ProductWithCategory) {
  return {
    id: product.id,
    name: product.name,
    categoryId: product.categoryId,
    categoryName: product.category?.name ?? null,
    brand: product.brand,
    model: product.model,
    compatibility: product.compatibility,
    description: product.description,
    price: Number(product.price),
    stockQuantity: product.stockQuantity,
    minStock: product.minStock,
    sku: product.sku,
    imageUrl: product.imageUrl,
    active: product.active,
    stockStatus: getStockStatus(product.stockQuantity, product.minStock),
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

async function resolveCategoryId(storeId: string, categoryName?: string) {
  if (!categoryName) return null;
  const category = await db.category.upsert({
    where: { storeId_name: { storeId, name: categoryName } },
    update: {},
    create: { storeId, name: categoryName },
  });
  return category.id;
}

export type ProductFilters = {
  search?: string;
  stockStatus?: StockStatus | "all";
  activeOnly?: boolean;
};

export async function listProducts(storeId: string, filters: ProductFilters = {}) {
  const where: Prisma.ProductWhereInput = {
    storeId,
    ...(filters.activeOnly ? { active: true } : {}),
    ...(filters.search
      ? {
          OR: [
            { name: { contains: filters.search, mode: "insensitive" } },
            { sku: { contains: filters.search, mode: "insensitive" } },
            { model: { contains: filters.search, mode: "insensitive" } },
            { brand: { contains: filters.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const products = await db.product.findMany({
    where,
    include: { category: true },
    orderBy: { name: "asc" },
  });

  const serialized = products.map(serializeProduct);

  // Estoque baixo/zerado depende de comparar duas colunas da mesma linha
  // (quantidade x mínimo), então o filtro é feito em memória. Para um
  // catálogo muito grande isso migraria para uma view ou coluna calculada.
  if (!filters.stockStatus || filters.stockStatus === "all") return serialized;
  return serialized.filter((product) => product.stockStatus === filters.stockStatus);
}

export async function getProduct(storeId: string, id: string) {
  const product = await db.product.findFirst({
    where: { id, storeId },
    include: { category: true },
  });
  return product ? serializeProduct(product) : null;
}

export async function createProduct(storeId: string, input: ProductInput) {
  const categoryId = await resolveCategoryId(storeId, input.categoryName);

  const product = await db.product.create({
    data: {
      storeId,
      categoryId,
      name: input.name,
      brand: input.brand ?? null,
      model: input.model ?? null,
      compatibility: input.compatibility ?? null,
      description: input.description ?? null,
      price: input.price,
      stockQuantity: input.stockQuantity,
      minStock: input.minStock,
      sku: input.sku,
      imageUrl: input.imageUrl ?? null,
      active: input.active ?? true,
    },
    include: { category: true },
  });

  return serializeProduct(product);
}

export async function updateProduct(storeId: string, id: string, input: ProductUpdateInput) {
  const existing = await db.product.findFirst({ where: { id, storeId } });
  if (!existing) return null;

  const categoryId =
    input.categoryName !== undefined
      ? await resolveCategoryId(storeId, input.categoryName)
      : undefined;

  const product = await db.product.update({
    where: { id },
    data: {
      ...(categoryId !== undefined ? { categoryId } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.brand !== undefined ? { brand: input.brand ?? null } : {}),
      ...(input.model !== undefined ? { model: input.model ?? null } : {}),
      ...(input.compatibility !== undefined ? { compatibility: input.compatibility ?? null } : {}),
      ...(input.description !== undefined ? { description: input.description ?? null } : {}),
      ...(input.price !== undefined ? { price: input.price } : {}),
      ...(input.stockQuantity !== undefined ? { stockQuantity: input.stockQuantity } : {}),
      ...(input.minStock !== undefined ? { minStock: input.minStock } : {}),
      ...(input.sku !== undefined ? { sku: input.sku } : {}),
      ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl ?? null } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
    },
    include: { category: true },
  });

  return serializeProduct(product);
}

export async function deleteProduct(storeId: string, id: string) {
  const existing = await db.product.findFirst({ where: { id, storeId } });
  if (!existing) return null;

  await db.product.delete({ where: { id } });
  return true;
}

export async function listCategories(storeId: string) {
  return db.category.findMany({ where: { storeId }, orderBy: { name: "asc" } });
}

const CATEGORY_EMOJI: Record<string, string> = {
  tela: "📱",
  bateria: "🔋",
  camera: "📷",
  "conector de carga": "🔌",
  capa: "🛡️",
  carregador: "⚡",
  fone: "🎧",
  pelicula: "📲",
};

export function getCategoryEmoji(categoryName?: string | null): string {
  if (!categoryName) return "🔧";
  return CATEGORY_EMOJI[normalizedTokens(categoryName).join(" ")] ?? "🔧";
}

// Marcas que o cliente pode citar mesmo sem a loja ter nenhum produto delas —
// citar uma marca que não temos deve dar "não encontrei", nunca a peça de
// outra marca.
const KNOWN_BRANDS = [
  "apple",
  "iphone",
  "samsung",
  "galaxy",
  "motorola",
  "moto",
  "xiaomi",
  "redmi",
  "poco",
  "lg",
  "asus",
  "zenfone",
  "nokia",
  "lenovo",
  "realme",
  "oppo",
  "huawei",
  "oneplus",
  "positivo",
  "multilaser",
  "infinix",
  "tecno",
];

/** Distância de edição (Levenshtein) — pra tolerar erro de digitação tipo "sansumg". */
function editDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[b.length];
}

function maxTypos(token: string): number {
  if (/\d/.test(token)) return 0; // número de modelo tem que bater exato ("11" ≠ "12")
  // Palavra curta não é corrigida: "fica" virava "faca" e listava faca.
  if (token.length >= 7) return 2;
  if (token.length >= 5) return 1;
  return 0;
}

/** Troca um token com erro de digitação pela palavra conhecida mais próxima (ou mantém, se nenhuma for próxima). */
function correctTypo(token: string, vocabulary: Set<string>): string {
  if (vocabulary.has(token)) return token;
  const limit = maxTypos(token);
  if (limit === 0) return token;

  let best: { word: string; distance: number } | null = null;
  for (const word of vocabulary) {
    if (Math.abs(word.length - token.length) > limit) continue;
    const distance = editDistance(token, word);
    if (distance <= limit && (!best || distance < best.distance)) best = { word, distance };
  }
  return best?.word ?? token;
}

function tokenMatches(queryToken: string, productTokens: Set<string>): boolean {
  if (productTokens.has(queryToken)) return true;
  // Número e modelo com letra ("iphonex" x "iphonexs") têm que bater por inteiro.
  if (/\d/.test(queryToken) || queryToken.length < 4 || IPHONE_LETTER_MODELS.includes(queryToken)) return false;
  // plural/sufixo simples: "telas" x "tela", "conector" x "conectores"
  for (const token of productTokens) {
    if (token.length >= 4 && (token.startsWith(queryToken) || queryToken.startsWith(token))) return true;
  }
  return false;
}

// Tipos de peça e os nomes que lojas e clientes usam para cada um. Cada loja
// cadastra de um jeito ("FRONTAL IPHONE 11", "DISPLAY", "TELA"); o cliente diz
// "tela". Se o cliente citou um tipo, o produto tem que ser desse tipo — senão
// "tela iphone 11" listava bateria, tampa e campainha de iPhone 11.
const PART_TYPE_GROUPS: string[][] = [
  // OLED, INCELL, LCD... são a qualidade da tela, não sinônimos: diferenciam as opções.
  ["tela", "ft", "frontal", "frontais", "display", "displays", "modulo"],
  ["bateria", "pilha"],
  ["conector", "dock"],
  ["camera", "lente"],
  ["capa", "capinha", "case", "capinhas"],
  ["campainha", "falante"],
  ["auricular"],
  ["tampa", "traseira"],
  ["pelicula"],
  ["biometria"],
  ["carregador", "fonte"],
  ["cabo"],
  ["fone"],
  ["sensor", "proximidade"],
  ["flex"],
  ["botao", "botoes"],
  ["microfone"],
  ["vibracall", "vibra"],
  ["carcaca", "chassi"],
  ["gaveta", "bandeja"],
  ["antena"],
  ["placa"],
];

// Palavras que o cliente usa sem descrever a peça. Fora delas, uma palavra que
// não existe em nenhum produto da loja ("sensor" numa loja sem sensor) quer
// dizer que não temos — e não que é para listar tudo do aparelho.
const GENERIC_WORDS = new Set([
  "preco", "precos", "valor", "valores", "barato", "barata", "baratinho", "quanto", "custa", "custo",
  "original", "originais", "paralela", "paralelo", "nova", "novo", "novos", "novas", "boa", "bom", "boas",
  "peca", "pecas", "aparelho", "celular", "telefone", "modelo", "linha", "unidade", "unidades",
  "favor", "obrigado", "obrigada", "quero", "queria", "preciso", "precisava", "voces", "voce",
  "algum", "alguma", "esse", "essa", "isso", "aquele", "aquela", "mesmo", "mesma", "outra", "outro",
  "troca", "trocar", "conserto", "consertar", "arrumar", "quebrou", "quebrada", "quebrado", "trincada",
  "trincou", "para", "mais", "menos", "melhor", "qualidade", "disponivel", "estoque", "hoje", "agora",
  "urgente", "ainda", "tambem", "aqui", "certo", "certinho", "tipo", "completa", "completo",
  // conversa (sem peça nenhuma): "assim fica difícil de comprar", "vou levar aí pra testar"
  // perguntas: "qual o valor da tela do redmi note 12?"
  "qual", "quais", "onde", "como", "sabe", "saber", "informar", "informa", "orcamento", "cotacao", "consultar",
  "tenho", "temos", "teria", "teriam", "possui", "existe", "chegou", "disponibilidade",
  "assim", "fica", "ficar", "dificil", "facil", "comprar", "compra", "vender", "atencao", "levar", "testar",
  "teste", "amigo", "amiga", "desculpa", "tudo", "beleza", "nada", "olha", "foto", "imagem", "audio",
  "video", "manda", "mandar", "ver", "verdade", "pode", "consegue", "seria", "sera", "entao", "sobre",
  "querer", "vou", "gostaria", "precisando", "procurando",
]);

function partTypeGroup(token: string): string[] | undefined {
  return PART_TYPE_GROUPS.find((group) => group.some((word) => tokenMatches(token, new Set([word]))));
}

// Nomes da mesma marca: cliente diz "Galaxy A12", loja cadastra "SAMSUNG A12".
// (Xiaomi/Redmi não: "Xiaomi 13" e "Redmi 13" são aparelhos diferentes.)
const BRAND_GROUPS: string[][] = [
  ["samsung", "galaxy"],
  ["apple", "iphone"],
];

/** O token do cliente aparece no produto — direto, ou por um sinônimo do mesmo tipo de peça ou marca. */
function tokenSatisfied(token: string, productTokens: Set<string>): boolean {
  if (tokenMatches(token, productTokens)) return true;
  const brandGroup = BRAND_GROUPS.find((group) => group.includes(token));
  if (brandGroup?.some((word) => productTokens.has(word))) return true;
  const group = partTypeGroup(token);
  return group ? group.some((word) => tokenMatches(word, productTokens)) : false;
}

// Variações da mesma peça escritas abreviadas: "FRONTAL C/ARO", "ORIG.S/ARO",
// e o cliente diz "sem aro", "s/aro" ou "s aro". Viram um token só
// ("sem_aro"/"com_aro"), mantendo também a palavra solta ("aro").
const FEATURE_WORDS = ["aro", "moldura", "chassi", "flex", "ci", "cola", "lente", "tampa", "botao", "biometria", "digital"];

const IPHONE_LETTER_MODELS = ["iphonex", "iphonexr", "iphonexs", "iphonese"];

const GLUED_BRAND_REGEX = new RegExp(
  `(^|[^a-z])(${["motorola", "moto", "iphone", "samsung", "galaxy", "redmi", "xiaomi", "poco", "realme", "infinix", "lenovo", "nokia", "asus", "oppo", "tecno", "lg"].join("|")})(?=[a-z]?\\d)`,
  "g"
);

function tagFeatures(text: string): string {
  const features = FEATURE_WORDS.join("|");
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    // "+" = Plus ("Note 12 Pro+", "S8+", "6s+")
    .replace(/([a-z0-9])\s*\+(?=[^a-z0-9]|$)/g, "$1 plus")
    // Abreviações das lojas: "PW"/"PWR" = Power ("MOTO G8 PW", "g8pw", "G9 PWR")
    .replace(/(\d)pwr?(?=[^a-z]|$)/g, "$1 power")
    .replace(/(^|[^a-z0-9])pwr?(?=[^a-z]|$)/g, "$1power")
    // Marca grudada no modelo: "motog22" → "moto g22", "iphone11" → "iphone 11"
    .replace(GLUED_BRAND_REGEX, "$1$2 ")
    // iPhone com letra no lugar do número (X, XR, XS, SE): vira um token de modelo
    // ("iphonexr"), senão "x" (curto) e "se" (palavra comum) sumiam e "bateria
    // iphone x" listava todas as baterias de iPhone
    .replace(/(^|[^a-z0-9])iphone\s+(xs|xr|x|se)(?=[^a-z0-9]|$)/g, "$1iphone $2 iphone$2")
    // ...e o mesmo depois da barra: "IPHONE X/XS" serve pro X e pro XS
    .replace(/(iphone(?:xs|xr|x|se)\s*\/\s*)(xs|xr|x|se)(?=[^a-z0-9]|$)/g, "$1$2 iphone$2")
    // Letra do modelo separada: "13 c" → "13c", "g 22" → "g22", "a 12" → "a12" ("11 e 12" fica)
    .replace(/(\d)\s+([b-df-hj-np-tv-z])(?=[^a-z0-9]|$)/g, "$1$2")
    .replace(/(^|[^a-z0-9])([a-df-hj-np-tv-z])\s+(\d{1,3})(?=[^a-z0-9]|$)/g, "$1$2$3")
    // "câmera frontal" é câmera, não tela — sem isso "frontal" casava com o sinônimo de tela
    .replace(/(^|[^a-z0-9])(?:camera|cam)\s+frontal(?=[^a-z0-9]|$)/g, "$1camera camera_frontal")
    .replace(/(^|[^a-z0-9])s\s*\/\s*([a-z]{2,})/g, "$1 sem_$2 $2 ")
    .replace(/(^|[^a-z0-9])c\s*\/\s*([a-z]{2,})/g, "$1 com_$2 $2 ")
    .replace(new RegExp(`(^|\\s)(?:sem|s)\\s+(${features})(?=\\s|$)`, "g"), "$1sem_$2 $2")
    .replace(new RegExp(`(^|\\s)(?:com|c)\\s+(${features})(?=\\s|$)`, "g"), "$1com_$2 $2")
    .replace(/(^|\s)sem\s+([a-z]{2,})/g, "$1sem_$2 $2")
    .replace(/(^|\s)com\s+([a-z]{2,})/g, "$1com_$2 $2");
}

function featureTokens(text: string): string[] {
  return normalizedTokens(tagFeatures(text));
}

// Versões do mesmo aparelho. "iPhone 11" não é "iPhone 11 Pro": se o cliente
// não citou a versão, peças de Pro/Max/Plus... só entram se não houver a do
// modelo básico.
const VARIANT_WORDS = new Set(["pro", "max", "plus", "mini", "ultra", "lite", "fe", "prime", "power", "play", "neo", "note", "edge", "fusion"]);

const LEADING_VARIANT_WORDS = new Set(["note", "edge"]);

const isModelToken = (token: string) => /\d/.test(token) || IPHONE_LETTER_MODELS.includes(token);

/**
 * Palavras de versão coladas no número do modelo: depois dele ("S23 ULTRA",
 * "13 PRO MAX", "G8 POWER") ou, para Note/Edge, antes ("REDMI NOTE 9", "EDGE
 * 50"). Solta no nome não é versão do aparelho: em "BATERIA IPHONE 11 HK ULTRA"
 * o Ultra é a linha da bateria, e em "FLEX POWER G31" o Power é a peça.
 */
function modelVariants(tokens: string[]): Set<string> {
  const variants = new Set<string>();
  tokens.forEach((token, index) => {
    if (!isModelToken(token)) return;
    for (let after = index + 1; after < tokens.length && VARIANT_WORDS.has(tokens[after]); after++) variants.add(tokens[after]);
    for (let before = index - 1; before >= 0 && LEADING_VARIANT_WORDS.has(tokens[before]); before--) variants.add(tokens[before]);
  });
  return variants;
}

const isFeatureToken = (token: string) => token.startsWith("sem_") || token.startsWith("com_");
const oppositeFeature = (token: string) => (token.startsWith("sem_") ? `com_${token.slice(4)}` : `sem_${token.slice(4)}`);

type IndexedProduct = {
  product: ProductWithCategory;
  /** nome/marca/modelo/compatibilidade/categoria — o que identifica a peça */
  identity: Set<string>;
  /** identity + descrição — só pra pontuar, nunca pra exigir */
  all: Set<string>;
  /** Pedaços separados por "/" — cada um é um modelo compatível ("12/12 PRO" = 12 e 12 Pro). */
  segments: { tokens: Set<string>; variants: Set<string> }[];
  nameLength: number;
};

export type ProductSearchResult =
  | { kind: "found"; product: SerializedProduct }
  | { kind: "ambiguous"; options: SerializedProduct[] }
  /** Só conversa, sem nenhuma palavra de peça ou modelo. */
  | { kind: "unclear" }
  /** Pediu o tipo de peça sem o aparelho e há opções demais ("tem bateria?"). */
  | { kind: "need_model"; partWords: string[] }
  | { kind: "not_found" };

/**
 * Busca "tolerante" de produto por texto livre (o que o cliente escreveu no
 * WhatsApp, já limpo pela camada de IA). Não usa IA para decidir o produto.
 *
 * Regras:
 * - Marca, modelo (qualquer palavra com número, ou que aparece no campo
 *   modelo/marca de algum produto) e tipo de peça (categoria) citados pelo
 *   cliente são OBRIGATÓRIOS — "bateria samsung" nunca devolve bateria de
 *   iPhone; se não tiver, é "não encontrado".
 * - Erros de digitação leves são corrigidos contra o vocabulário do catálogo
 *   + marcas conhecidas ("sansumg" → "samsung"). Números nunca são corrigidos.
 * - Se mais de um produto empata no topo ("tem bateria?", "tela de iphone"
 *   com vários modelos), devolve "ambiguous" pra Donna perguntar o modelo.
 *
 * Suficiente para um catálogo pequeno/médio; um catálogo muito grande
 * migraria isso para busca full-text no banco (Postgres `tsvector`, Meilisearch...).
 */
export function matchProducts(products: ProductWithCategory[], queryText: string): ProductSearchResult {
  const indexed: IndexedProduct[] = products.map((product) => {
    const identityTokens = featureTokens(
      [product.name, product.brand, product.model, product.compatibility, product.category?.name].filter(Boolean).join(" ")
    );
    const descriptionTokens = product.description ? featureTokens(product.description) : [];
    const segments = tagFeatures([product.name, product.model, product.compatibility].filter(Boolean).join(" / "))
      .split("/")
      .map((segment) => normalizedTokens(segment))
      .filter((tokens) => tokens.length > 0)
      .map((tokens) => ({ tokens: new Set(tokens), variants: modelVariants(tokens) }));
    return {
      product,
      identity: new Set(identityTokens),
      all: new Set([...identityTokens, ...descriptionTokens]),
      segments,
      nameLength: normalizedTokens(product.name).length,
    };
  });

  const categoryWords = new Set(products.flatMap((p) => (p.category ? normalizedTokens(p.category.name) : [])));
  const identifierWords = new Set([
    ...KNOWN_BRANDS,
    ...IPHONE_LETTER_MODELS,
    ...products.flatMap((p) => normalizedTokens([p.brand, p.model].filter(Boolean).join(" "))),
  ]);
  const vocabulary = new Set([
    ...KNOWN_BRANDS,
    ...PART_TYPE_GROUPS.flat(),
    ...indexed.flatMap((item) => [...item.all]),
  ]);

  const queryTokens = featureTokens(queryText).map((token) =>
    isFeatureToken(token) || GENERIC_WORDS.has(token) ? token : correctTypo(token, vocabulary)
  );
  if (queryTokens.length === 0) return { kind: "not_found" };

  // 4G/5G é a rede, não o modelo: a loja nem sempre escreve ("A22" serve pra "a22 4g").
  const isIdentifier = (token: string) => (/\d/.test(token) && !/^[2-5]g$/.test(token)) || identifierWords.has(token);
  const isCategory = (token: string) => [...categoryWords].some((word) => tokenMatches(token, new Set([word])));

  // Só conversa, nenhuma palavra de peça ou modelo ("assim fica difícil de
  // comprar", "obrigada pela atenção") → não é busca.
  const catalogWords = new Set(indexed.flatMap((item) => [...item.all]));
  const isProductWord = (token: string) =>
    !GENERIC_WORDS.has(token) &&
    (isIdentifier(token) || isFeatureToken(token) || partTypeGroup(token) !== undefined || tokenSatisfied(token, catalogWords));
  if (!queryTokens.some(isProductWord)) return { kind: "unclear" };

  // Palavra que descreve a peça mas não aparece em nenhum produto da loja → não temos.
  // Detalhe que a loja não escreve ("flex power g31 e botão de acabamento") não
  // derruba o pedido quando já há um tipo de peça que a loja tem; um tipo de peça
  // que a loja não tem ("sensor") continua dando "não temos".
  // A primeira peça citada é a principal: "sensor da tela" é sensor; em "flex
  // power e botão de acabamento", o botão (2ª peça) e o que vem depois dele são
  // detalhe e não derrubam o flex. Fora isso, palavra desconhecida é parte do
  // modelo pedido ("edge 50 fusion") e, sem ela no catálogo, não temos.
  const partTypeIndexes = queryTokens.flatMap((token, index) => (partTypeGroup(token) !== undefined ? [index] : []));
  const mainPartType = partTypeIndexes.length > 0 ? queryTokens[partTypeIndexes[0]] : undefined;
  const secondPartIndex = partTypeIndexes.length > 1 ? partTypeIndexes[1] : Infinity;
  const unknownWords = queryTokens.filter(
    (token, index) =>
      (partTypeGroup(token) !== undefined ? token === mainPartType : index < secondPartIndex) &&
      token.length >= 4 &&
      !/\d/.test(token) &&
      !isFeatureToken(token) &&
      !VARIANT_WORDS.has(token) &&
      !GENERIC_WORDS.has(token) &&
      !KNOWN_BRANDS.includes(token) &&
      !tokenSatisfied(token, catalogWords)
  );
  if (unknownWords.length > 0) return { kind: "not_found" };

  // Tipos de peça citados: com um só, a peça tem que ser dele. Com mais de um
  // ("sensor da tela"), basta ser de um deles.
  const partTypeTokens = queryTokens.filter((token) => partTypeGroup(token) !== undefined);
  const distinctPartTypes = new Set(partTypeTokens.map((token) => partTypeGroup(token)));
  const partTypeRequiredAll = distinctPartTypes.size <= 1;
  // Linha Redmi Note: muita loja cadastra como "XIAOMI NOTE 12", sem "Redmi".
  const redmiNote = queryTokens.includes("redmi") && queryTokens.includes("note");
  const required = queryTokens.filter(
    (token) =>
      !(redmiNote && token === "redmi") &&
      (isIdentifier(token) ||
      (partTypeGroup(token) !== undefined ? partTypeRequiredAll : isCategory(token)))
  );

  let candidates = indexed
    .filter((item) => required.every((token) => tokenSatisfied(token, item.identity)))
    .filter((item) => partTypeRequiredAll || partTypeTokens.some((token) => tokenSatisfied(token, item.identity)))
    // pediu "sem aro" → nunca oferecer "com aro" (e vice-versa)
    .filter((item) => !queryTokens.some((token) => isFeatureToken(token) && item.identity.has(oppositeFeature(token))))
    .map((item) => ({ item, score: queryTokens.filter((token) => tokenSatisfied(token, item.all)).length }))
    .filter(({ score }) => score > 0)
    // mais palavras batendo primeiro; empate → nome mais curto ("iPhone 11" antes de "iPhone 11 Pro")
    .sort((a, b) => b.score - a.score || a.item.nameLength - b.item.nameLength);

  if (candidates.length === 0) return { kind: "not_found" };

  const queryModelNumbers = queryTokens.filter(isModelToken);
  const askedVariantSet = modelVariants(queryTokens);
  const askedVariants = [...askedVariantSet];
  // Um modelo listado serve se tem exatamente a versão pedida: nem a menos
  // ("12/12 PRO" não serve pra "12 Pro Max") nem a mais ("12 PRO MAX" não
  // serve pra "12").
  const segmentFits = (segment: IndexedProduct["segments"][number]) =>
    askedVariants.every((token) => segment.variants.has(token)) &&
    ![...segment.variants].some((token) => !askedVariantSet.has(token));
  const hasUnaskedVariant = ({ item }: (typeof candidates)[number]) => {
    const withModel = item.segments.filter((segment) => queryModelNumbers.some((token) => segment.tokens.has(token)));
    const relevant = withModel.length > 0 ? withModel : item.segments;
    if (relevant.length === 0) return askedVariants.length > 0;
    return !relevant.some(segmentFits);
  };
  // Sem número de modelo ("com aro", "tela original") não há versão para comparar.
  if (queryModelNumbers.length > 0) {
    if (candidates.some((candidate) => !hasUnaskedVariant(candidate))) {
      candidates = candidates.filter((candidate) => !hasUnaskedVariant(candidate));
    } else {
      // Só existe para outra versão ("Edge 50" quando pediram "Edge 50 Fusion"):
      // a loja não quer oferecer peça de outro aparelho → não temos.
      return { kind: "not_found" };
    }
  }

  // Empate no topo = o cliente não disse o suficiente pra escolher ("bateria",
  // "tela de iphone" com vários modelos) → Donna pergunta em vez de chutar.
  const tied = candidates.filter(({ score }) => score === candidates[0].score);
  // "tem bateria?" sem aparelho e muitas opções: perguntar o modelo em vez de
  // listar 5 baterias quaisquer.
  const saidModel = queryTokens.some((token) => isIdentifier(token));
  if (!saidModel && tied.length > 5) {
    return { kind: "need_model", partWords: partTypeWords(queryText) };
  }
  if (tied.length > 1) {
    const options = tied
      .slice(0, 5)
      .map(({ item }) => serializeProduct(item.product))
      .sort((a, b) => Number(b.stockQuantity > 0) - Number(a.stockQuantity > 0));
    return { kind: "ambiguous", options };
  }

  return { kind: "found", product: serializeProduct(candidates[0].item.product) };
}

/** Palavras de tipo de peça no texto ("tem essa bateria" → ["bateria"]), para lembrar o que o cliente procura. */
export function partTypeWords(text: string): string[] {
  return featureTokens(text).filter((token) => partTypeGroup(token) !== undefined);
}

/** Busca só entre as opções que a Donna acabou de listar ("sem aro" depois de mostrar C/ARO e S/ARO). */
export async function searchProductAmong(storeId: string, productIds: string[], queryText: string): Promise<ProductSearchResult> {
  const products = await db.product.findMany({
    where: { storeId, active: true, id: { in: productIds } },
    include: { category: true },
  });
  return matchProducts(products, queryText);
}

export async function searchProduct(storeId: string, queryText: string): Promise<ProductSearchResult> {
  const products = await db.product.findMany({
    where: { storeId, active: true },
    include: { category: true },
  });
  return matchProducts(products, queryText);
}

// ---------------------------------------------------------------------------
// IMPORTAÇÃO VIA PLANILHA
// ---------------------------------------------------------------------------

export type ImportRow = {
  name: string;
  categoryName?: string;
  brand?: string;
  model?: string;
  compatibility?: string;
  description?: string;
  price: number;
  stockQuantity?: number;
  minStock?: number;
  sku?: string;
  imageUrl?: string;
};

export type ImportRowResult = {
  index: number;
  productName: string;
  action: "created" | "updated" | "error";
  error?: string;
};

async function generateUniqueSku(storeId: string, row: ImportRow): Promise<string> {
  const parts = [row.categoryName, row.brand, row.model].filter(Boolean).join(" ") || row.name;
  const base =
    normalizedTokens(parts)
      .map((word) => word.slice(0, 3).toUpperCase())
      .join("-")
      .slice(0, 20) || "PROD";

  let counter = 1;
  let candidate = `${base}-${String(counter).padStart(3, "0")}`;
  while (await db.product.findFirst({ where: { storeId, sku: candidate } })) {
    counter += 1;
    candidate = `${base}-${String(counter).padStart(3, "0")}`;
  }
  return candidate;
}

function describeImportError(error: unknown): string {
  // Erros do Prisma trazem stack trace com trecho da query no `message` —
  // nunca repassar isso pro cliente. Só usamos `.message` para os erros que
  // nós mesmos lançamos de propósito (Error simples, sem `code`).
  if (error instanceof Error && "code" in error) {
    if (error.code === "P2002") return "Já existe um produto com esse SKU";
    return "Erro ao salvar produto no banco de dados";
  }
  if (error instanceof Error) return error.message;
  return "Erro desconhecido";
}

/**
 * Importa produtos de uma planilha. Como a loja pode não ter um código
 * (SKU) próprio ainda, o casamento com produtos existentes é feito pelo
 * NOME (sem acento/maiúsculas) — se bater, atualiza preço/estoque; se não,
 * cria um produto novo com um SKU gerado automaticamente. Cada linha é
 * processada de forma independente: um erro numa linha não impede as
 * outras de serem importadas.
 */
/**
 * Planilha marcada como "estoque completo da loja": produto ativo com estoque
 * que não aparece nela (mesmo nome, sem diferenciar maiúsculas — igual à
 * importação) fica com estoque 0, para a Donna parar de oferecer o que saiu do
 * sistema da loja. Devolve quantos foram zerados.
 */
export async function zeroStockMissingFromSpreadsheet(storeId: string, names: string[]): Promise<number> {
  const keep = new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean));
  if (keep.size === 0) return 0;

  const inStock = await db.product.findMany({
    where: { storeId, active: true, stockQuantity: { gt: 0 } },
    select: { id: true, name: true },
  });
  const missing = inStock.filter((product) => !keep.has(product.name.trim().toLowerCase())).map((product) => product.id);
  if (missing.length === 0) return 0;

  const { count } = await db.product.updateMany({
    where: { storeId, id: { in: missing } },
    data: { stockQuantity: 0 },
  });
  return count;
}

export async function importProducts(storeId: string, rows: ImportRow[]): Promise<ImportRowResult[]> {
  const results: ImportRowResult[] = [];
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId } });

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    try {
      const name = row.name?.trim();
      if (!name) throw new Error("Nome vazio");
      if (!Number.isFinite(row.price) || row.price <= 0) throw new Error("Preço inválido");

      const categoryId = row.categoryName ? await resolveCategoryId(storeId, row.categoryName) : undefined;
      const existing = await db.product.findFirst({
        where: { storeId, name: { equals: name, mode: "insensitive" } },
      });

      if (existing) {
        await db.product.update({
          where: { id: existing.id },
          data: {
            price: row.price,
            ...(row.stockQuantity !== undefined ? { stockQuantity: row.stockQuantity } : {}),
            ...(categoryId !== undefined ? { categoryId } : {}),
            ...(row.brand ? { brand: row.brand } : {}),
            ...(row.model ? { model: row.model } : {}),
            ...(row.compatibility ? { compatibility: row.compatibility } : {}),
            ...(row.description ? { description: row.description } : {}),
            ...(row.minStock !== undefined ? { minStock: row.minStock } : {}),
            ...(row.imageUrl ? { imageUrl: row.imageUrl } : {}),
          },
        });
        results.push({ index, action: "updated", productName: name });
        continue;
      }

      const sku = row.sku?.trim() || (await generateUniqueSku(storeId, row));
      await db.product.create({
        data: {
          storeId,
          categoryId: categoryId ?? null,
          name,
          brand: row.brand ?? null,
          model: row.model ?? null,
          compatibility: row.compatibility ?? null,
          description: row.description ?? null,
          price: row.price,
          stockQuantity: row.stockQuantity ?? 0,
          minStock: row.minStock ?? store.defaultMinStock,
          sku,
          imageUrl: row.imageUrl ?? null,
          active: true,
        },
      });
      results.push({ index, action: "created", productName: name });
    } catch (error) {
      results.push({
        index,
        action: "error",
        productName: row.name || `Linha ${index + 2}`,
        error: describeImportError(error),
      });
    }
  }

  return results;
}
