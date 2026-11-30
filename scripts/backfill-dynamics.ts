/**
 * Rattrapage ponctuel de l'équilibre gauche/droite et de la puissance (champs ajoutés à la lecture des
 * fichiers FIT le 30 nov. 2026) : relit le FIT des courses récentes déjà chargées et remplace leurs séries
 * seulement si le nouveau fichier apporte l'un de ces champs. Garmin seulement, jamais Claude.
 *
 *   npx tsx --conditions=react-server scripts/backfill-dynamics.ts <profil> [--weeks=20] [--dry-run]
 */
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const [profileId, ...flags] = process.argv.slice(2);
  if (!profileId) throw new Error("Profil manquant : backfill-dynamics.ts <profil>");
  const weeks = Number(flags.find((flag) => flag.startsWith("--weeks="))?.slice(8) ?? 20);
  const dryRun = flags.includes("--dry-run");
  const { getRegistry, runAs, toMember } = await import("@/lib/profiles/context");
  const { createActivityRepository } = await import("@/lib/db/repositories/activity-repository");
  const { getGarminSource } = await import("@/lib/source/garmin");
  const record = getRegistry().find(profileId);
  if (!record) throw new Error(`Profil inconnu : ${profileId}`);
  const source = getGarminSource(record.garminEnvVar ?? "GARMIN_API_KEY");
  await runAs(toMember(record), async () => {
    const repository = createActivityRepository();
    const since = new Date(Date.now() - weeks * 7 * 86_400_000).toISOString();
    const rows = repository.findSince(since, ["running", "trail_running", "treadmill_running"]).filter((row) => row.detailStatus === "ready");
    let updated = 0;
    let checked = 0;
    for (const row of rows) {
      const stored = repository.getDetail(row.id)?.streams;
      if (!stored || stored.groundContactBalancePct || stored.powerW) continue;
      checked += 1;
      try {
        const detail = await source.getActivityDetail(row.sourceId, row.sourceType);
        const fresh = detail.streams;
        const gained = fresh && (fresh.groundContactBalancePct || fresh.powerW) && fresh.timeS.length === stored.timeS.length;
        if (gained && !dryRun) repository.saveDetail(row.id, detail);
        if (gained) updated += 1;
      } catch (error) {
        console.warn(`${row.id} : ${error instanceof Error ? error.message : String(error)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    console.log(`${profileId} : ${checked} séances relues, ${updated} ${dryRun ? "à compléter" : "complétées"} (équilibre ou puissance).`);
  });
}

void main();
