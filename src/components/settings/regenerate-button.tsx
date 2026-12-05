"use client";

import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type Status = { running: boolean; model: string; total: number; done: number; failed: number; finishedAt: string | null } | null;

const LABELS: Record<string, string> = { sonnet: "Sonnet", opus: "Opus", haiku: "Haiku" };

/**
 * Après un changement de modèle : refaire les analyses récentes avec le nouveau, pour comparer (les versions de
 * l'autre modèle restent consultables sur chaque séance, « Versions : … »).
 */
/** `whose` : « mes » sur son profil, « ses » pour un invité regardé (« voir comme »). */
export function RegenerateButton({ model, whose = "mes" }: { model: string; whose?: "mes" | "ses" }) {
  const [status, setStatus] = useState<Status>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/coach/regenerate", { cache: "no-store" }).catch(() => null);
    if (!response?.ok) return;
    const data = (await response.json()) as { status: Status; pending: number };
    setStatus(data.status);
    setPending(data.pending);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- avancement lu sur le serveur à l'ouverture et à chaque changement de modèle
    void refresh();
  }, [refresh, model]);

  useEffect(() => {
    if (!status?.running) return;
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [status?.running, refresh]);

  async function start() {
    setError(null);
    const response = await fetch("/api/coach/regenerate", { method: "POST" }).catch(() => null);
    if (!response?.ok) {
      setError("La relance n'a pas pu démarrer.");
      return;
    }
    setStatus(((await response.json()) as { status: Status }).status);
  }

  const label = LABELS[model] ?? model;
  return (
    <div style={{ marginTop: 14 }}>
      <button type="button" className="btn" style={{ whiteSpace: "normal", textAlign: "left" }} onClick={() => void start()} disabled={status?.running}>
        <RefreshCw size={14} /> Refaire {whose} analyses récentes avec {label}{pending ? ` (${pending})` : ""}
      </button>
      <p className="muted small" style={{ marginTop: 6 }}>
        {status?.running
          ? `En cours avec ${LABELS[status.model] ?? status.model} : ${status.done + status.failed} sur ${status.total}…`
          : status?.finishedAt
            ? `Dernière relance (${LABELS[status.model] ?? status.model}) : ${status.done} sur ${status.total} refaites${status.failed ? `, ${status.failed} en échec` : ""}. Chaque séance montre ensuite « Versions » pour comparer.`
            : "Séances analysées ces 6 dernières semaines, puis le conseil du jour ; une analyse déjà faite avec ce modèle ne coûte rien."}
        {error ? <span className="text-warning"> {error}</span> : null}
      </p>
    </div>
  );
}
