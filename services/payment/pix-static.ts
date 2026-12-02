import QRCode from "qrcode";
import { db } from "@/lib/db";
import { PIX_KEY_TYPE_LABELS, buildStaticPixCode, type PixKeyType } from "@/lib/pix";

export type StorePixConfig = {
  pixKeyType: string | null;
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

/** QR Code da chave da loja, sem valor (cliente pediu "me manda o pix" sem pedido). */
export function storePixQrUrl(storeId: string): string | null {
  const baseUrl = publicBaseUrl();
  return baseUrl ? `${baseUrl}/api/pix-qr-store/${storeId}` : null;
}

export function pixKeyTypeLabel(store: StorePixConfig): string {
  return PIX_KEY_TYPE_LABELS[store.pixKeyType as PixKeyType] ?? "chave";
}

/** Pix do pedido ainda pendente, para reenviar quando o cliente pede o Pix de novo. */
export async function findPendingOrderPix(orderId: string) {
  const payment = await db.payment.findFirst({
    where: { orderId, provider: "pix", order: { status: "PENDING" } },
    select: { copyPasteCode: true, amount: true },
  });
  if (!payment?.copyPasteCode) return null;
  const baseUrl = publicBaseUrl();
  return {
    copyPasteCode: payment.copyPasteCode,
    amount: Number(payment.amount),
    qrImageUrl: baseUrl ? `${baseUrl}/api/pix-qr/${orderId}` : null,
  };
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
