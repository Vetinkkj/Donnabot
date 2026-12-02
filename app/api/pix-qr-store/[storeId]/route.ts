import QRCode from "qrcode";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { buildStaticPixCode } from "@/lib/pix";

/**
 * QR Code da chave Pix da loja, sem valor (o cliente digita no app do banco).
 * Público porque o WhatsApp baixa a imagem por link; a chave Pix é feita para
 * ser divulgada.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ storeId: string }> }) {
  try {
    const { storeId } = await params;
    const store = await db.store.findUnique({
      where: { id: storeId },
      select: { pixKey: true, pixMerchantName: true, pixCity: true },
    });
    if (!store?.pixKey || !store.pixMerchantName || !store.pixCity) {
      return NextResponse.json({ error: "Não encontrado" }, { status: 404 });
    }

    const code = buildStaticPixCode({ key: store.pixKey, merchantName: store.pixMerchantName, city: store.pixCity });
    const png = await QRCode.toBuffer(code, { margin: 2, width: 512 });
    return new NextResponse(new Uint8Array(png), {
      headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" },
    });
  } catch (error) {
    console.error("[GET /api/pix-qr-store/:storeId]", error);
    return NextResponse.json({ error: "Erro ao gerar QR Code" }, { status: 500 });
  }
}
