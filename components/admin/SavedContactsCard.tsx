"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/admin/page-ui";

export type SavedContactsInfo = {
  enabled: boolean;
  counts: { phone: number; manual: number; total: number };
  /** ISO — quando a agenda do WhatsApp foi pedida à Meta (só dá uma vez). */
  syncRequestedAt: string | null;
};

const dateFmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

/**
 * "Responder só contatos salvos": a lista junta a agenda do WhatsApp Business
 * da loja e os números marcados em Clientes. Salva na hora.
 */
export function SavedContactsCard({ initial }: { initial: SavedContactsInfo }) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [syncRequestedAt, setSyncRequestedAt] = useState(initial.syncRequestedAt);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);

  async function toggle(next: boolean) {
    setSaving(true);
    setMessage(null);
    setEnabled(next);
    try {
      const res = await fetch("/api/admin/settings/saved-contacts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setEnabled(!next);
      setMessage({ tone: "error", text: "Não consegui salvar. Tente de novo." });
    } finally {
      setSaving(false);
    }
  }

  async function importPhoneContacts() {
    setSyncing(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/saved-contacts/sync", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Erro ao importar a agenda");
      setSyncRequestedAt(new Date().toISOString());
      setMessage({ tone: "ok", text: "Pedido enviado! Os contatos chegam em alguns minutos. Atualize a página para ver o total." });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Erro ao importar a agenda" });
    } finally {
      setSyncing(false);
    }
  }

  const { counts } = initial;

  return (
    <section className="rounded-2xl border border-white/[0.07] bg-zinc-900/50 px-5 py-4 sm:px-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[15px] font-semibold text-zinc-50">Responder só contatos salvos</p>
          <p className="mt-0.5 text-[13px] text-zinc-400">
            {enabled
              ? "Ligado: a Donna só responde números salvos. Quem não está salvo cai no Atendimento para a sua equipe."
              : "Desligado: a Donna responde todo mundo que mandar mensagem."}
          </p>
        </div>
        <Switch
          checked={enabled}
          onChange={toggle}
          disabled={saving}
          label="Responder só contatos salvos"
        />
      </div>

      {enabled && syncRequestedAt === null && (
        <div role="alert" className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/[0.08] px-4 py-3 text-[13px] text-amber-200">
          <strong className="font-semibold">Atenção: a agenda do WhatsApp ainda não foi importada.</strong> Por enquanto a Donna só
          reconhece {counts.total === 1 ? "1 número salvo" : `${counts.total} números salvos`}. Os clientes que já estão na agenda do
          celular vão ficar sem resposta até você clicar em <strong className="font-semibold">“Importar agenda do WhatsApp”</strong> abaixo.
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3 rounded-xl bg-white/[0.03] px-4 py-3 text-[13px] text-zinc-400">
        <p>
          <span className="font-medium text-zinc-200">{counts.total} {counts.total === 1 ? "número salvo" : "números salvos"}</span>
          {" — "}
          {counts.phone} da agenda do WhatsApp, {counts.manual} {counts.manual === 1 ? "marcado" : "marcados"} em{" "}
          <Link href="/customers" className="text-emerald-400 underline underline-offset-2">
            Clientes
          </Link>
          .
        </p>
        <p>
          Contatos novos ou editados na agenda do WhatsApp Business da loja entram sozinhos. Para trazer os que já estão salvos,
          importe a agenda (a Meta só deixa fazer isso <strong className="text-zinc-300">uma vez</strong>).
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="secondary" onClick={importPhoneContacts} disabled={syncing || syncRequestedAt !== null}>
            {syncing ? "Importando…" : "Importar agenda do WhatsApp"}
          </Button>
          {syncRequestedAt && (
            <span className="text-zinc-500">Agenda importada em {dateFmt.format(new Date(syncRequestedAt))}.</span>
          )}
        </div>
        {message && (
          <p className={message.tone === "error" ? "text-red-400" : "text-emerald-400"}>{message.text}</p>
        )}
      </div>
    </section>
  );
}
