import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

/**
 * Imagem PNG do QR Code Pix de um pedido. Pública porque o WhatsApp (Meta e
 * Twilio) só envia imagem baixando de uma URL; o id do pedido não é
 * adivinhável e só sai a imagem de pedido ainda pendente.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await params;
    const payment = await db.payment.findFirst({
      where: { orderId, provider: "pix", order: { status: "PENDING" } },
      select: { qrCode: true },
    });
    const base64 = payment?.qrCode?.split(",")[1];
    if (!base64) return NextResponse.json({ error: "Não encontrado" }, { status: 404 });

    return new NextResponse(new Uint8Array(Buffer.from(base64, "base64")), {
      headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" },
    });
  } catch (error) {
    console.error("[GET /api/pix-qr/:orderId]", error);
    return NextResponse.json({ error: "Erro ao gerar QR Code" }, { status: 500 });
  }
}
