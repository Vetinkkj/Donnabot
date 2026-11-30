import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminStoreId } from "@/lib/current-store";
import { db } from "@/lib/db";

const bodySchema = z.object({ enabled: z.boolean() });

/** Liga/desliga "responder só contatos salvos". Vale na hora. */
export async function PATCH(request: NextRequest) {
  try {
    const storeId = await getAdminStoreId();
    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });

    const store = await db.store.update({
      where: { id: storeId },
      data: { replyOnlySavedContacts: parsed.data.enabled },
      select: { replyOnlySavedContacts: true },
    });
    return NextResponse.json({ data: store });
  } catch (error) {
    console.error("[PATCH /api/admin/settings/saved-contacts]", error);
    return NextResponse.json({ error: "Erro ao salvar" }, { status: 500 });
  }
}
