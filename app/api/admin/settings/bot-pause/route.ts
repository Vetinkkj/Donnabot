import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminStoreId } from "@/lib/current-store";
import { db } from "@/lib/db";

const bodySchema = z.object({ paused: z.boolean() });

/** Pausa/retoma a Donna para todos os clientes da loja. Vale na hora, sem o "Salvar" do formulário. */
export async function PATCH(request: NextRequest) {
  try {
    const storeId = await getAdminStoreId();
    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }

    const store = await db.store.update({
      where: { id: storeId },
      data: { botPaused: parsed.data.paused },
      select: { botPaused: true },
    });
    return NextResponse.json({ data: store });
  } catch (error) {
    console.error("[PATCH /api/admin/settings/bot-pause]", error);
    return NextResponse.json({ error: "Erro ao pausar/retomar a Donna" }, { status: 500 });
  }
}
