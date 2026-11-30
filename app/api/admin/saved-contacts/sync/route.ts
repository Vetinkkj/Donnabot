import { NextResponse } from "next/server";
import { getAdminStoreId } from "@/lib/current-store";
import { ContactsSyncError, requestPhoneContactsSync } from "@/services/saved-contacts";

/** Pede à Meta a agenda do WhatsApp Business da loja (só uma vez por número). */
export async function POST() {
  try {
    const storeId = await getAdminStoreId();
    await requestPhoneContactsSync(storeId);
    return NextResponse.json({ data: { requested: true } });
  } catch (error) {
    if (error instanceof ContactsSyncError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[POST /api/admin/saved-contacts/sync]", error);
    return NextResponse.json({ error: "Erro ao importar a agenda" }, { status: 500 });
  }
}
