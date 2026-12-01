/**
 * Relance des analyses du coach après un changement des consignes (version de prompt nouvelle : les anciennes
 * analyses s'affichent « à mettre à jour »). Pour chaque profil actif : les séances déjà analysées depuis N jours,
 * puis le conseil du jour. Décidé par Bastien ; compté comme une préparation, hors plafonds des invités ; arrêt
 * automatique si la fenêtre de 5 h ou de 7 jours de l'abonnement dépasse le seuil (95 % par défaut).
 *
 * Usage (sur les données de PROD, avec le même code que la prod en ligne) :
 *   npx tsx --conditions=react-server scripts/regenerate-analyses.ts [--days=42] [--profiles=bastien,benoit] [--activity=garmin:…] [--dry-run] [--max-utilization=0.95]
 */
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const DAYS = Number(arg("days") ?? 42);
const ONLY = arg("profiles")?.split(",") ?? null;
const DRY = process.argv.includes("--dry-run");
/** Une seule séance (identifiant d'activité) : relance ciblée, sans le conseil du jour. */
const ACTIVITY = arg("activity") ?? null;
const MAX_UTILIZATION = Number(arg("max-utilization") ?? 0.95);

async function main() {
  const { getRegistry, runAs } = await import("@/lib/profiles/context");
  const { createCoachOutputRepository } = await import("@/lib/db/repositories/coach-output-repository");
  const { analyzeSession, getDashboard, loadContext } = await import("@/lib/server/analytics");
  const { regenerateOutlookCoach, regenerateSessionCoach } = await import("@/lib/server/coach-service");
  const { readRateLimits } = await import("@/lib/server/usage");
  const { addDays } = await import("@/lib/dates");

  const saturated = () => Object.values(readRateLimits()).some((window) => (window.utilization ?? 0) >= MAX_UTILIZATION && (!window.resetsAt || Date.parse(window.resetsAt) > Date.now()));
  const members = getRegistry().list().filter((record) => !record.disabledAt && record.testOf == null && (!ONLY || ONLY.includes(record.id)));
  let calls = 0;
  for (const record of members) {
    const member = { id: record.id, name: record.name, role: record.role };
    await runAs(member, async () => {
      const context = loadContext();
      const since = addDays(context.today, -DAYS);
      const analysed = new Set(createCoachOutputRepository().recent("session", 500).map((row) => row.subject));
      const runs = ACTIVITY ? context.runs.filter((run) => run.id === ACTIVITY) : context.runs.filter((run) => run.localDate >= since && analysed.has(run.id));
      if (ACTIVITY && !runs.length) return;
      console.log(`${record.id} : ${runs.length} séance(s) déjà analysée(s) depuis ${since}, + conseil du jour`);
      if (DRY) return;
      for (const run of runs) {
        if (saturated()) { console.log("Arrêt : abonnement au seuil."); return; }
        const analysis = analyzeSession(run.id, context);
        if (!analysis) continue;
        const result = await regenerateSessionCoach(analysis);
        calls += 1;
        console.log(`  ${run.localDate} : ${result.status}${result.status === "error" ? ` (${result.kind})` : ""}`);
      }
      if (saturated() || ACTIVITY) return;
      const outlook = await regenerateOutlookCoach(getDashboard());
      calls += 1;
      console.log(`  conseil du jour : ${outlook.status}`);
    });
  }
  console.log(`${calls} relance(s).`);
}

void main();
