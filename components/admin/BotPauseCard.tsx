"use client";

import { useState } from "react";
import { cn } from "@/lib/cn";
import { Switch } from "@/components/admin/page-ui";

/**
 * Pausa geral da Donna: desligada, ela não responde nenhum cliente e as
 * mensagens ficam no Atendimento para a equipe. Salva na hora (não depende do
 * "Salvar" do formulário), porque é algo que a loja liga às pressas.
 */
export function BotPauseCard({ initialPaused }: { initialPaused: boolean }) {
  const [paused, setPaused] = useState(initialPaused);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(nextActive: boolean) {
    const nextPaused = !nextActive;
    setSaving(true);
    setError(null);
    setPaused(nextPaused);
    try {
      const res = await fetch("/api/admin/settings/bot-pause", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: nextPaused }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setPaused(!nextPaused);
      setError("Não consegui salvar. Tente de novo.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className={cn(
        "rounded-2xl border px-5 py-4 sm:px-6",
        paused ? "border-amber-500/40 bg-amber-500/[0.07]" : "border-white/[0.07] bg-zinc-900/50"
      )}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <p id="bot-pause-label" className="text-[15px] font-semibold text-zinc-50">
            {paused ? "Donna pausada" : "Donna respondendo os clientes"}
          </p>
          <p className="mt-0.5 text-[13px] text-zinc-400">
            {paused
              ? "Ela não está respondendo ninguém. As mensagens continuam chegando no Atendimento para a sua equipe responder."
              : "Desligue para pausar a Donna em todas as conversas de uma vez (ex.: estoque desatualizado, feriado). Vale na hora."}
          </p>
          {error && <p className="mt-1 text-[13px] text-red-400">{error}</p>}
        </div>
        <Switch
          checked={!paused}
          onChange={toggle}
          disabled={saving}
          label={paused ? "Retomar a Donna para todos os clientes" : "Pausar a Donna para todos os clientes"}
        />
      </div>
    </section>
  );
}
