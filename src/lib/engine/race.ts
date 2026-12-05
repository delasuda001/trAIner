import { formatClock, formatDate } from "@/lib/formatters";
import type { ActivityMetrics } from "./activity-metrics";
import { RACE_LIKE_AEROBIC_EFFECT } from "./prescription";
import type { Signal, SessionVerdict } from "./verdict";

/**
 * Effort de course : une distance de course (5 km, 10 km, semi, marathon) courue en continu et à fond.
 * Une course ne se juge pas face à des footings ni avec une consigne d'entraînement : on regarde le chrono,
 * face aux courses précédentes sur la même distance, et la gestion de l'allure (deux moitiés).
 *
 * Pas d'indice tiré du nom : Garmin nomme « Course à pied » toutes les sorties en français.
 */

export type RaceDistance = { label: string; name: string; distanceKm: number };

export const RACE_DISTANCES: RaceDistance[] = [
  { label: "5 km", name: "5 km", distanceKm: 5 },
  { label: "10 km", name: "10 km", distanceKm: 10 },
  { label: "semi", name: "semi-marathon", distanceKm: 21.0975 },
  { label: "marathon", name: "marathon", distanceKm: 42.195 },
];

/** Le GPS mesure plutôt trop long ; un parcours certifié mesure rarement moins. */
const DISTANCE_BELOW = 0.99;
const DISTANCE_ABOVE = 1.035;
/** Sans effet d'entraînement de la montre : au moins cette part du temps en Z4–Z5 (5 et 10 km seulement). */
const RACE_HIGH_ZONE_SHARE = 0.6;

export type RaceRun = {
  id: string;
  localDate: string;
  distanceM: number | null;
  movingTimeS: number | null;
  /** Temps écoulé : le chrono d'une course compte les arrêts (ravitaillements). */
  elapsedTimeS?: number | null;
  aerobicTrainingEffect?: number | null;
  metrics: Pick<ActivityMetrics, "structure" | "zoneShares">;
};

export type RaceRecognition = RaceDistance & { timeS: number };

export function recognizeRace(run: RaceRun): RaceRecognition | null {
  if (run.metrics.structure !== "continuous" || !run.distanceM || !run.movingTimeS) return null;
  const km = run.distanceM / 1000;
  const distance = RACE_DISTANCES.find((race) => km >= race.distanceKm * DISTANCE_BELOW && km <= race.distanceKm * DISTANCE_ABOVE);
  if (!distance) return null;
  const effort = run.aerobicTrainingEffect ?? 0;
  const shares = run.metrics.zoneShares;
  const high = shares ? shares[3] + shares[4] : 0;
  const allOut = effort >= RACE_LIKE_AEROBIC_EFFECT || (distance.distanceKm <= 10 && high >= RACE_HIGH_ZONE_SHARE);
  if (!allOut) return null;
  // Chrono ramené à la distance officielle (le GPS ajoute souvent quelques centaines de mètres).
  const raw = run.elapsedTimeS && run.elapsedTimeS >= run.movingTimeS && run.elapsedTimeS <= run.movingTimeS * 1.05 ? run.elapsedTimeS : run.movingTimeS;
  const timeS = Math.round(km > distance.distanceKm ? (raw * distance.distanceKm) / km : raw);
  return { ...distance, timeS };
}

/** Écart de chrono lisible : « 2 min 10 s », « 45 s ». */
function gapText(seconds: number): string {
  const s = Math.abs(Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${minutes} min ${String(rest).padStart(2, "0")} s` : `${minutes} min`;
}

/**
 * Verdict d'une course : chrono face à la meilleure course précédente sur la même distance (3 ans au plus),
 * puis gestion de l'allure. Une course plus lente n'est pas « en dessous de tes repères » : le parcours,
 * la météo et l'objectif du jour comptent ; on dit le fait.
 */
export function raceVerdict(race: RaceRecognition, previous: Array<{ localDate: string; race: RaceRecognition }>, pacing: Signal[]): SessionVerdict {
  const best = [...previous].sort((a, b) => a.race.timeS - b.race.timeS)[0] ?? null;
  const chrono = `${race.name} en ${formatClock(race.timeS)}`;
  const signals: Signal[] = [];
  let level: SessionVerdict["level"] = "no_reference";
  let headline = `Course : ${chrono}. Première course sur cette distance dans tes données : elle sert de repère.`;
  if (best) {
    const gap = best.race.timeS - race.timeS;
    const when = formatDate(best.localDate, "medium");
    if (gap >= 5) {
      level = "above";
      headline = `Course : ${chrono}, ${gapText(gap)} plus vite que ta meilleure (${formatClock(best.race.timeS)} le ${when}).`;
      signals.push({ key: "race_time", tone: "good", weight: 3, primary: true, label: headline });
    } else if (gap > -5) {
      level = "in_line";
      headline = `Course : ${chrono}, ton meilleur temps égalé (${formatClock(best.race.timeS)} le ${when}).`;
      signals.push({ key: "race_time", tone: "good", weight: 3, primary: true, label: headline });
    } else {
      level = "in_line";
      headline = `Course : ${chrono}, ${gapText(gap)} de plus que ta meilleure (${formatClock(best.race.timeS)} le ${when}) ; le parcours et la météo comptent.`;
      signals.push({ key: "race_time", tone: "neutral", weight: 3, primary: true, label: headline });
    }
  } else {
    signals.push({ key: "race_time", tone: "neutral", weight: 3, primary: true, label: headline });
  }
  signals.push(...pacing);
  const good = signals.filter((signal) => signal.tone === "good").sort((a, b) => b.weight - a.weight)[0];
  const watch = signals.filter((signal) => signal.tone === "watch").sort((a, b) => b.weight - a.weight)[0];
  return { level, headline, signals, wentWell: good?.label ?? null, toWork: watch?.label ?? null, fewComparables: false };
}
