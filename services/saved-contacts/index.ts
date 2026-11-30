import { db } from "@/lib/db";
import { META_GRAPH_URL } from "@/lib/meta";
import { resolveStoreWhatsAppConfig } from "@/services/store";

/**
 * "Responder só contatos salvos": a lista junta a agenda do WhatsApp Business
 * da loja (a Meta manda pelo webhook `smb_app_state_sync`) e os números
 * marcados à mão na tela de Clientes.
 */

/**
 * Chave para comparar números: só dígitos, e celular brasileiro sem o 9 extra —
 * o WhatsApp às vezes manda "55 11 9xxxx-xxxx" e às vezes "55 11 xxxx-xxxx"
 * para o mesmo número. A Meta sempre manda o DDI, então ele não é deduzido.
 */
export function phoneKey(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("55") && digits.length === 13 && digits[4] === "9") {
    return digits.slice(0, 4) + digits.slice(5);
  }
  return digits;
}

export async function isSavedContact(storeId: string, phone: string): Promise<boolean> {
  const found = await db.savedContact.findUnique({
    where: { storeId_phoneKey: { storeId, phoneKey: phoneKey(phone) } },
    select: { id: true },
  });
  return found !== null;
}

/** Chaves salvas da loja — para marcar a lista de clientes de uma vez. */
export async function listSavedPhoneKeys(storeId: string): Promise<Set<string>> {
  const rows = await db.savedContact.findMany({ where: { storeId }, select: { phoneKey: true } });
  return new Set(rows.map((row) => row.phoneKey));
}

export async function countSavedContacts(storeId: string) {
  const [phone, manual] = await Promise.all([
    db.savedContact.count({ where: { storeId, source: "PHONE" } }),
    db.savedContact.count({ where: { storeId, source: "MANUAL" } }),
  ]);
  return { phone, manual, total: phone + manual };
}

/** Marcar/desmarcar à mão (tela de Clientes). Desmarcar tira o número da lista, venha de onde vier. */
export async function setContactSaved(storeId: string, phone: string, name: string | null, saved: boolean) {
  const key = phoneKey(phone);
  if (!saved) {
    await db.savedContact.deleteMany({ where: { storeId, phoneKey: key } });
    return;
  }
  await db.savedContact.upsert({
    where: { storeId_phoneKey: { storeId, phoneKey: key } },
    create: { storeId, phoneKey: key, phone, name, source: "MANUAL" },
    update: {},
  });
}

export type PhoneContactSyncEntry = {
  type?: string;
  action?: string;
  contact?: { full_name?: string; first_name?: string; phone_number?: string };
};

/**
 * Evento da agenda do WhatsApp Business: contato adicionado, editado ou
 * removido no app da loja (e a carga inicial, quando a loja pede a importação).
 * Remover da agenda não apaga um número que a loja marcou à mão na Donna.
 */
export async function applyPhoneContactSync(storeId: string, entries: PhoneContactSyncEntry[]) {
  for (const entry of entries) {
    const phone = entry.contact?.phone_number;
    if (entry.type !== "contact" || !phone) continue;
    const key = phoneKey(phone);
    if (!key) continue;

    if (entry.action === "remove") {
      await db.savedContact.deleteMany({ where: { storeId, phoneKey: key, source: "PHONE" } });
      continue;
    }

    const name = entry.contact?.full_name || entry.contact?.first_name || null;
    await db.savedContact.upsert({
      where: { storeId_phoneKey: { storeId, phoneKey: key } },
      create: { storeId, phoneKey: key, phone, name, source: "PHONE" },
      update: { name: name ?? undefined },
    });
  }
}

export class ContactsSyncError extends Error {}

/**
 * Pede à Meta a agenda do WhatsApp Business da loja. A Meta só aceita isso UMA
 * vez por número conectado; os contatos chegam depois, pelo webhook.
 */
export async function requestPhoneContactsSync(storeId: string) {
  const store = await db.store.findUniqueOrThrow({ where: { id: storeId } });
  if (store.contactsSyncRequestedAt) {
    throw new ContactsSyncError("A agenda já foi importada antes. A Meta só permite fazer isso uma vez por número.");
  }

  const config = resolveStoreWhatsAppConfig(store);
  if (config.provider !== "meta") {
    throw new ContactsSyncError("Disponível só para números conectados pelo WhatsApp da Meta.");
  }

  const res = await fetch(`${META_GRAPH_URL}/${config.phoneNumberId}/smb_app_data`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", sync_type: "smb_app_state_sync" }),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) {
    console.error("[requestPhoneContactsSync] Meta recusou", res.status, json.error?.message);
    throw new ContactsSyncError(
      "A Meta recusou a importação da agenda. Isso acontece se ela já foi feita antes ou se o número não está no modo de coexistência (app + Donna)."
    );
  }

  await db.store.update({ where: { id: storeId }, data: { contactsSyncRequestedAt: new Date() } });
}
