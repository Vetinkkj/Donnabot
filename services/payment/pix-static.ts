import QRCode from "qrcode";
import { db } from "@/lib/db";
import { buildStaticPixCode } from "@/lib/pix";

export type StorePixConfig = {
  pixKey: string | null;
  pixMerchantName: string | null;
  pixCity: string | null;
  name: string;
};

export function storeHasPix(store: StorePixConfig): boolean {
  return Boolean(store.pixKey && store.pixMerchantName && store.pixCity);
}

/** Endereço público do site (o WhatsApp baixa a imagem do QR Code por link). */
function publicBaseUrl(): string | null {
  const url = process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  return url ? url.replace(/\/$/, "") : null;
}

/**
 * Pix estático com o valor do pedido, na chave da loja. Fica salvo como o
 * pagamento do pedido (provider "pix"), pendente até o atendente marcar como
 * pago — chave Pix não avisa sozinha quando o cliente paga.
 */
export async function createStaticPixPayment(store: StorePixConfig, orderId: string, amount: number) {
  if (!storeHasPix(store)) return null;

  const copyPasteCode = buildStaticPixCode({
    key: store.pixKey!,
    merchantName: store.pixMerchantName!,
    city: store.pixCity!,
    amount,
    txid: `PED${orderId.slice(-6).toUpperCase()}`,
  });
  const qrCode = await QRCode.toDataURL(copyPasteCode, { margin: 2, width: 512 });

  await db.payment.upsert({
    where: { orderId },
    create: { orderId, provider: "pix", qrCode, copyPasteCode, amount, status: "PENDING" },
    update: { provider: "pix", qrCode, copyPasteCode, amount },
  });

  const baseUrl = publicBaseUrl();
  return { copyPasteCode, qrImageUrl: baseUrl ? `${baseUrl}/api/pix-qr/${orderId}` : null };
}
