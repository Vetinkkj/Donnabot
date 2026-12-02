/**
 * Pix "copia e cola" estático (BR Code, padrão EMV do Banco Central) a partir
 * da chave Pix da loja. Não passa por gateway: o dinheiro cai direto na conta
 * da chave, e a confirmação do pagamento é manual (comprovante → atendente).
 */

export const PIX_KEY_TYPES = ["cpf_cnpj", "phone", "email", "random"] as const;
export type PixKeyType = (typeof PIX_KEY_TYPES)[number];

export const PIX_KEY_TYPE_LABELS: Record<PixKeyType, string> = {
  cpf_cnpj: "CPF ou CNPJ",
  phone: "Celular",
  email: "E-mail",
  random: "Chave aleatória",
};

/** Deixa a chave no formato que o Pix exige, ou devolve um erro em português. */
export function normalizePixKey(type: PixKeyType, raw: string): { key: string } | { error: string } {
  const value = raw.trim();
  if (type === "cpf_cnpj") {
    const digits = value.replace(/\D/g, "");
    if (digits.length !== 11 && digits.length !== 14) return { error: "CPF tem 11 números e CNPJ tem 14." };
    return { key: digits };
  }
  if (type === "phone") {
    let digits = value.replace(/\D/g, "");
    if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
    if (!digits.startsWith("55") || (digits.length !== 12 && digits.length !== 13)) {
      return { error: "Celular inválido. Use DDD + número, ex.: (11) 98765-4321." };
    }
    return { key: `+${digits}` };
  }
  if (type === "email") {
    const email = value.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 77) return { error: "E-mail inválido." };
    return { key: email };
  }
  const random = value.toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(random)) {
    return { error: "Chave aleatória inválida. Ela tem 36 caracteres, ex.: 123e4567-e89b-12d3-a456-426614174000." };
  }
  return { key: random };
}

/** Texto aceito no BR Code: sem acento, maiúsculo, só letras/números/espaço, cortado no tamanho máximo. */
function emvText(value: string, maxLength: number): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
}

function field(id: string, value: string): string {
  return `${id}${String(value.length).padStart(2, "0")}${value}`;
}

/** CRC16-CCITT (polinômio 0x1021, início 0xFFFF), exigido no campo 63 do BR Code. */
export function crc16(payload: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(payload, "utf8")) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export type StaticPixParams = {
  /** Chave já normalizada (normalizePixKey). */
  key: string;
  merchantName: string;
  city: string;
  /** Valor em reais; sem valor, o cliente digita no app do banco. */
  amount?: number;
  /** Identificador que aparece no extrato da loja (só letras e números, até 25). */
  txid?: string;
};

export function buildStaticPixCode({ key, merchantName, city, amount, txid }: StaticPixParams): string {
  const accountInfo = field("00", "BR.GOV.BCB.PIX") + field("01", key);
  const reference = (txid ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***";

  const payload =
    field("00", "01") +
    field("26", accountInfo) +
    field("52", "0000") +
    field("53", "986") +
    (amount !== undefined && amount > 0 ? field("54", amount.toFixed(2)) : "") +
    field("58", "BR") +
    field("59", emvText(merchantName, 25) || "LOJA") +
    field("60", emvText(city, 15) || "BRASIL") +
    field("62", field("05", reference)) +
    "6304";

  return payload + crc16(payload);
}
