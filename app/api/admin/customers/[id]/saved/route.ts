import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminStoreId } from "@/lib/current-store";
import { db } from "@/lib/db";
import { setContactSaved } from "@/services/saved-contacts";

const bodySchema = z.object({ saved: z.boolean() });

/** Marca/desmarca o cliente como contato salvo (para "responder só contatos salvos"). */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const storeId = await getAdminStoreId();
    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });

    const customer = await db.customer.findFirst({ where: { id, storeId }, select: { whatsappPhone: true, name: true } });
    if (!customer) return NextResponse.json({ error: "Cliente não encontrado" }, { status: 404 });

    await setContactSaved(storeId, customer.whatsappPhone, customer.name, parsed.data.saved);
    return NextResponse.json({ data: { saved: parsed.data.saved } });
  } catch (error) {
    console.error("[PUT /api/admin/customers/:id/saved]", error);
    return NextResponse.json({ error: "Erro ao salvar contato" }, { status: 500 });
  }
}
