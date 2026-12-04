import "server-only";

import { z } from "zod";
import { addDays } from "@/lib/dates";
import { createAppStateRepository } from "@/lib/db/repositories/app-state-repository";
import { createCoachOutputRepository } from "@/lib/db/repositories/coach-output-repository";
import { analyzeSession, getDashboard, loadContext } from "./analytics";
import { generateOutlookCoach, generateSessionCoach, prepareOutlookCoach, prepareSessionCoach, regenerateOutlookCoach, regenerateSessionCoach } from "./coach-service";

/**
 * Relance des analyses récentes avec les consignes et le modèle en place : séances déjà analysées depuis `days`
 * jours, puis le conseil du jour. Bastien la lance depuis Paramètres après un changement de modèle (pour comparer,
 * les versions des autres modèles restent consultables), ou en ligne de commande pour tous les profils après un
 * changement de consignes (`operator` : hors plafonds des invités). Une analyse déjà à jour ne coûte rien.
 */

export const REGENERATE_DAYS = 42;
export const REGENERATE_STATUS_KEY = "regenerate_status";

export const regenerateStatusSchema = z.object({
  running: z.boolean(),
  model: z.string(),
  total: z.number().int(),
  done: z.number().int(),
  failed: z.number().int(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type RegenerateStatus = z.infer<typeof regenerateStatusSchema>;

/** Séances du profil actif déjà analysées (tous modèles) depuis `days` jours. */
export function regenerateTargets(days = REGENERATE_DAYS): string[] {
  const context = loadContext();
  const since = addDays(context.today, -days);
  const analysed = new Set(createCoachOutputRepository().recent("session", 500).map((row) => row.subject));
  return context.runs.filter((run) => run.localDate >= since && analysed.has(run.id)).map((run) => run.id);
}

/**
 * À appeler dans le contexte du profil (runAs). `onProgress` après chaque analyse ; s'arrête si `stop()` le demande.
 * `preparation` : relance par Bastien pour un invité (« voir comme ») : comptée comme une préparation, sous la garde
 * de l'abonnement et le plafond commun, hors plafonds personnels de l'invité.
 */
export async function regenerateRecent(options: { days?: number; operator?: boolean; preparation?: boolean; onProgress?: (done: number, failed: number, total: number) => void; stop?: () => boolean } = {}): Promise<{ done: number; failed: number; total: number }> {
  const ids = regenerateTargets(options.days);
  const total = ids.length + 1;
  let done = 0;
  let failed = 0;
  const context = loadContext();
  for (const id of ids) {
    if (options.stop?.()) break;
    const analysis = analyzeSession(id, context);
    if (!analysis) continue;
    const result = options.operator ? await regenerateSessionCoach(analysis) : options.preparation ? await prepareSessionCoach(analysis) : await generateSessionCoach(analysis);
    if (result.status === "ready") done += 1;
    else failed += 1;
    options.onProgress?.(done, failed, total);
  }
  if (!options.stop?.()) {
    const outlook = options.operator ? await regenerateOutlookCoach(getDashboard()) : options.preparation ? await prepareOutlookCoach(getDashboard()) : await generateOutlookCoach(getDashboard());
    if (outlook.status === "ready") done += 1;
    else failed += 1;
    options.onProgress?.(done, failed, total);
  }
  return { done, failed, total };
}

export function readRegenerateStatus(): RegenerateStatus | null {
  return createAppStateRepository().get(REGENERATE_STATUS_KEY, regenerateStatusSchema) ?? null;
}
