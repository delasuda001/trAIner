/**
 * Profils fictifs pour éprouver le coach (environnement de TEST uniquement) : coureurs de niveaux et
 * d'objectifs variés, avec des séances synthétiques réalistes (séries à 1 Hz, tours, dynamique de
 * course, bien-être). Aucun appel externe ; refuse de tourner hors de data/test.
 *
 * Usage :
 *   source data/test/env.sh && npx tsx --conditions=react-server scripts/synthetic-profiles.ts create [id…]
 *   source data/test/env.sh && npx tsx --conditions=react-server scripts/synthetic-profiles.ts coach --out=<fichier.json> [--sessions=3] [id…]
 *
 * `create` (re)crée les profils `fx…` (base effacée puis régénérée, graine fixe : mêmes séances à chaque fois).
 * `coach` analyse les dernières séances puis le conseil du jour de chaque profil (appels réels, comptés comme
 * une préparation) et écrit charges utiles et sorties dans un fichier pour l'audit.
 */
import { loadEnvConfig } from "@next/env";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

loadEnvConfig(process.cwd());

const registryPath = process.env.SILLAGE_REGISTRY_PATH ?? "";
const profilesDir = process.env.SILLAGE_PROFILES_DIR ?? "";
if (!registryPath.includes("data/test") || !profilesDir.includes("data/test")) {
  console.error("Refusé : ce script ne tourne que sur l'environnement de test (source data/test/env.sh).");
  process.exit(1);
}

const TODAY = process.argv.find((arg) => arg.startsWith("--today="))?.slice(8) ?? new Date().toISOString().slice(0, 10);

// ---------- Aléa reproductible ----------
function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Modèle de coureur ----------
type Runner = {
  restHr: number;
  maxHr: number;
  ltHr: number;
  /** Vitesse au seuil (m/s) au début de la période, puis au dernier jour (progression linéaire). */
  ltSpeedStart: number;
  ltSpeedEnd: number;
  /** Cadence à 3 m/s (pas/min) et pente par m/s. */
  cadenceAt3: number;
  cadenceSlope: number;
  gctAt3: number;
  oscillationAt3: number;
  /** Équilibre gauche/droite (% gauche) au début et à la fin ; null = non mesuré. */
  balanceStart: number | null;
  balanceEnd: number | null;
  /** Masse (kg) pour la puissance ; null = puissance non mesurée. */
  massKg: number | null;
  /** Dynamique mesurée (capteur ou montre récente). */
  dynamics: boolean;
  /** Dérive cardiaque (bpm par heure) à allure constante. */
  driftBpmPerHour: number;
  /** Fatigue de foulée en fin d'effort long : cadence perdue et contact au sol gagné sur le dernier tiers. */
  lateCadenceLoss: number;
  lateGctGain: number;
};

type Segment = { kind: "warmup" | "run" | "rep" | "recovery" | "cooldown" | "walk"; durationS: number; speedFactor: number; lap: boolean };

type SessionSpec = {
  name: string;
  /** Segments en fraction de la vitesse seuil. */
  segments: Segment[];
  /** Perte de vitesse (%) entre la 1re et la dernière répétition. */
  repFadePct?: number;
  /** Tours : au km (montre en tours auto) ou par segment (séance guidée). */
  laps: "km" | "segments";
  elevationPerKm?: number;
  hrMissing?: boolean;
  feeling?: { perceivedEffort: number; note: string };
};

const easy = (minutes: number, factor = 0.78): SessionSpec => ({ name: "Course à pied", segments: [{ kind: "run", durationS: minutes * 60, speedFactor: factor, lap: false }], laps: "km" });

const runWalk = (blocks: number, runS: number, walkS: number, factor = 0.8): SessionSpec => ({
  name: "Course à pied",
  segments: Array.from({ length: blocks }, () => [
    { kind: "run" as const, durationS: runS, speedFactor: factor, lap: false },
    { kind: "walk" as const, durationS: walkS, speedFactor: 0.42, lap: false },
  ]).flat(),
  laps: "km",
});

const intervals = (reps: number, repS: number, factor: number, recoveryS: number, fadePct = 0, warmupMin = 15): SessionSpec => ({
  name: "Fractionné",
  segments: [
    { kind: "warmup", durationS: warmupMin * 60, speedFactor: 0.76, lap: true },
    ...Array.from({ length: reps }, (_, index) => [
      { kind: "rep" as const, durationS: repS, speedFactor: factor, lap: true },
      ...(index < reps - 1 ? [{ kind: "recovery" as const, durationS: recoveryS, speedFactor: 0.5, lap: true }] : []),
    ]).flat(),
    { kind: "cooldown", durationS: 10 * 60, speedFactor: 0.74, lap: true },
  ],
  repFadePct: fadePct,
  laps: "segments",
});

const tempo = (minutes: number, factor = 0.97): SessionSpec => ({
  name: "Tempo",
  segments: [
    { kind: "warmup", durationS: 15 * 60, speedFactor: 0.76, lap: true },
    { kind: "run", durationS: minutes * 60, speedFactor: factor, lap: true },
    { kind: "cooldown", durationS: 10 * 60, speedFactor: 0.74, lap: true },
  ],
  laps: "segments",
});

const long = (minutes: number, factor = 0.76): SessionSpec => ({ ...easy(minutes, factor), name: "Sortie longue" });

type Profile = {
  id: string;
  name: string;
  seed: number;
  runner: Runner;
  zones: "max" | "lthr";
  /** Seuil lu par la montre (sinon aucun). */
  watchThreshold: boolean;
  goal: Record<string, unknown> | null;
  /** Séance d'un jour donné (index de jour depuis le début, jour de semaine 0 = lundi), ou null. */
  plan: (day: { index: number; weekday: number; week: number; weeks: number; date: string; random: () => number }) => SessionSpec | null;
  weeks: number;
  /** Semaines plus anciennes, en résumés seulement (comme l'import Garmin d'un invité : séries des 12 dernières semaines). */
  historyWeeks: number;
  wellness: "full" | "none" | "stressed";
  startHour: number;
};

const baseRunner: Runner = { restHr: 52, maxHr: 188, ltHr: 168, ltSpeedStart: 3.9, ltSpeedEnd: 3.9, cadenceAt3: 166, cadenceSlope: 9, gctAt3: 262, oscillationAt3: 86, balanceStart: 50.1, balanceEnd: 50.0, massKg: null, dynamics: true, driftBpmPerHour: 6, lateCadenceLoss: 1, lateGctGain: 4 };

export const PROFILES: Profile[] = [
  {
    id: "fxlea", historyWeeks: 0, name: "Léa", seed: 11, weeks: 14, zones: "max", watchThreshold: false, wellness: "full", startHour: 18,
    runner: { ...baseRunner, restHr: 64, maxHr: 196, ltHr: 178, ltSpeedStart: 2.75, ltSpeedEnd: 3.05, cadenceAt3: 163, gctAt3: 292, oscillationAt3: 92, driftBpmPerHour: 10, lateCadenceLoss: 2, lateGctGain: 8 },
    goal: { title: "Finir mon premier 10 km", eventDate: "2027-03-21", distanceKm: 10, targetTimeS: null, runsPerWeek: 3, preferredDays: [1, 3, 6], note: "J'ai commencé à courir en août, avant je ne faisais pas de sport.", raceTargets: [] },
    plan: ({ weekday, week, random }) => {
      if (![1, 3, 6].includes(weekday) || random() < 0.12) return null;
      if (week < 5) return runWalk(6 + week, 180 + week * 30, 90, 0.84);
      return weekday === 6 ? easy(30 + week * 2, 0.84) : easy(25 + week, 0.85);
    },
  },
  {
    id: "fxhugo", historyWeeks: 36, name: "Hugo", seed: 22, weeks: 16, zones: "lthr", watchThreshold: true, wellness: "full", startHour: 7,
    runner: { ...baseRunner, restHr: 50, maxHr: 191, ltHr: 172, ltSpeedStart: 3.95, ltSpeedEnd: 4.12, cadenceAt3: 168, gctAt3: 255 },
    goal: { title: "10 km en 44 min", eventDate: "2027-02-14", distanceKm: 10, targetTimeS: 2640, runsPerWeek: 4, preferredDays: [1, 3, 5, 6], note: "", raceTargets: [{ distanceKm: 10, targetTimeS: 2640 }] },
    plan: ({ weekday, week, random }) => {
      if (random() < 0.08) return null;
      if (weekday === 1) return week % 2 ? intervals(6, 180, 1.07, 120, 1.5) : intervals(5, 300, 1.03, 120, 2.5);
      if (weekday === 3) return easy(45, 0.78);
      if (weekday === 5) return week % 3 === 0 ? tempo(20, 0.97) : easy(40, 0.77);
      if (weekday === 6) return long(70 + Math.min(week, 10) * 2, 0.76);
      return null;
    },
  },
  {
    id: "fxnadia", historyWeeks: 40, name: "Nadia", seed: 33, weeks: 16, zones: "lthr", watchThreshold: true, wellness: "full", startHour: 6,
    runner: { ...baseRunner, restHr: 44, maxHr: 184, ltHr: 167, ltSpeedStart: 4.42, ltSpeedEnd: 4.55, cadenceAt3: 172, cadenceSlope: 8, gctAt3: 238, oscillationAt3: 78, balanceStart: 49.8, balanceEnd: 49.9, massKg: 54, driftBpmPerHour: 4, lateCadenceLoss: 1, lateGctGain: 3 },
    goal: { title: "Marathon sous 3 h", eventDate: "2027-04-18", distanceKm: 42.195, targetTimeS: 10740, runsPerWeek: 6, preferredDays: [], note: "", raceTargets: [{ distanceKm: 42.195, targetTimeS: 10740 }, { distanceKm: 21.0975, targetTimeS: 5100 }] },
    plan: ({ weekday, week, random }) => {
      if (weekday === 0) return null;
      if (weekday === 1) return intervals(5, 360, 1.0, 90, 1);
      if (weekday === 3) return week % 2 ? tempo(30, 0.96) : intervals(8, 120, 1.08, 60, 2);
      if (weekday === 6) return long(110 + Math.min(week, 8) * 4, 0.78);
      if (weekday === 4 && random() < 0.3) return null;
      return easy(weekday === 5 ? 40 : 55, 0.77);
    },
  },
  {
    id: "fxmarc", historyWeeks: 30, name: "Marc", seed: 44, weeks: 14, zones: "max", watchThreshold: true, wellness: "full", startHour: 19,
    runner: { ...baseRunner, restHr: 58, maxHr: 182, ltHr: 164, ltSpeedStart: 3.45, ltSpeedEnd: 3.5, cadenceAt3: 151, cadenceSlope: 7, gctAt3: 298, oscillationAt3: 108, balanceStart: 50.4, balanceEnd: 50.6, driftBpmPerHour: 8, lateCadenceLoss: 7, lateGctGain: 20 },
    goal: { title: "Semi en 1:50", eventDate: "2027-03-28", distanceKm: 21.0975, targetTimeS: 6600, runsPerWeek: 3, preferredDays: [1, 3, 6], note: "On m'a dit que ma foulée était lourde.", raceTargets: [{ distanceKm: 21.0975, targetTimeS: 6600 }] },
    plan: ({ weekday, week, random }) => {
      if (random() < 0.1) return null;
      if (weekday === 1) return easy(45, 0.8);
      if (weekday === 3) return week % 2 ? intervals(5, 240, 1.02, 120, 3) : tempo(20, 0.95);
      if (weekday === 6) return long(75 + Math.min(week, 8) * 3, 0.78);
      return null;
    },
  },
  {
    id: "fxines", historyWeeks: 36, name: "Inès", seed: 55, weeks: 16, zones: "lthr", watchThreshold: true, wellness: "full", startHour: 12,
    runner: { ...baseRunner, restHr: 48, maxHr: 190, ltHr: 171, ltSpeedStart: 3.9, ltSpeedEnd: 3.95, cadenceAt3: 170, gctAt3: 250, balanceStart: 51.0, balanceEnd: 53.4, massKg: 58, driftBpmPerHour: 5 },
    goal: { title: "Semi en 1:40", eventDate: "2027-04-04", distanceKm: 21.0975, targetTimeS: 6000, runsPerWeek: 4, preferredDays: [], note: "", raceTargets: [{ distanceKm: 21.0975, targetTimeS: 6000 }] },
    plan: ({ weekday, week, random }) => {
      if (random() < 0.08) return null;
      if (weekday === 1) return easy(45, 0.78);
      if (weekday === 2) return week % 2 ? intervals(4, 480, 0.99, 120, 1.5) : tempo(25, 0.96);
      if (weekday === 4) return easy(40, 0.77);
      if (weekday === 6) return long(85 + Math.min(week, 8) * 3, 0.76);
      return null;
    },
  },
  {
    id: "fxpaul", historyWeeks: 30, name: "Paul", seed: 66, weeks: 16, zones: "max", watchThreshold: false, wellness: "none", startHour: 10,
    runner: { ...baseRunner, restHr: 60, maxHr: 185, ltHr: 165, ltSpeedStart: 3.3, ltSpeedEnd: 3.3, dynamics: false, balanceStart: null, balanceEnd: null },
    goal: null,
    plan: ({ index, random }) => {
      if (index % 11 !== 3 && !(index % 11 === 8 && random() < 0.4)) return null;
      const spec = easy(30 + Math.round(random() * 25), 0.8 + random() * 0.08);
      return random() < 0.35 ? { ...spec, hrMissing: true } : spec;
    },
  },
  {
    id: "fxclaire", historyWeeks: 36, name: "Claire", seed: 77, weeks: 20, zones: "lthr", watchThreshold: true, wellness: "full", startHour: 17,
    runner: { ...baseRunner, restHr: 50, maxHr: 187, ltHr: 169, ltSpeedStart: 4.05, ltSpeedEnd: 3.75, cadenceAt3: 171, gctAt3: 248, balanceStart: 49.6, balanceEnd: 49.4 },
    goal: { title: "Reprendre progressivement", eventDate: null, distanceKm: null, targetTimeS: null, runsPerWeek: 3, preferredDays: [], note: "Reprise après une fracture de fatigue au tibia en septembre ; feu vert du médecin début novembre.", raceTargets: [] },
    plan: ({ weekday, week, weeks }) => {
      // Arrêt de 8 semaines (semaines 7 à 14), puis reprise courte et progressive.
      if (week >= 7 && week < 15) return null;
      if (week < 7) {
        if (weekday === 1) return intervals(6, 240, 1.03, 90, 1);
        if (weekday === 3 || weekday === 5) return easy(50, 0.78);
        if (weekday === 6) return long(95, 0.76);
        return null;
      }
      const comeback = week - 15;
      if (![1, 3, 6].includes(weekday)) return null;
      return comeback < 2 ? runWalk(5 + comeback * 2, 240, 60, 0.8) : easy(25 + (week === weeks - 1 ? 10 : 5), 0.8);
    },
  },
  {
    id: "fxyanis", historyWeeks: 36, name: "Yanis", seed: 88, weeks: 14, zones: "lthr", watchThreshold: true, wellness: "stressed", startHour: 18,
    runner: { ...baseRunner, restHr: 47, maxHr: 197, ltHr: 179, ltSpeedStart: 4.3, ltSpeedEnd: 4.32, cadenceAt3: 174, gctAt3: 236, oscillationAt3: 80, massKg: 66, driftBpmPerHour: 6 },
    goal: { title: "5 km en 18:30", eventDate: "2026-12-20", distanceKm: 5, targetTimeS: 1110, runsPerWeek: 5, preferredDays: [], note: "", raceTargets: [{ distanceKm: 5, targetTimeS: 1110 }] },
    plan: ({ weekday, week, weeks }) => {
      const lastWeeks = week >= weeks - 2;
      if (weekday === 0) return lastWeeks ? intervals(10, 60, 1.18, 60, 3) : null;
      if (weekday === 1) return intervals(8, 120, 1.14, 60, lastWeeks ? 5 : 2);
      if (weekday === 3) return intervals(5, 240, 1.06, 120, lastWeeks ? 4 : 1.5);
      if (weekday === 4 && lastWeeks) return tempo(25, 1.0);
      if (weekday === 5) return easy(40, 0.82);
      if (weekday === 6) return { ...long(65, 0.8), ...(lastWeeks ? { feeling: { perceivedEffort: 9, note: "Jambes lourdes, dur de finir." } } : {}) };
      return null;
    },
  },
];

// ---------- Génération d'une séance ----------
function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function zonesOf(profile: Profile): [number, number, number, number, number] {
  const { maxHr, ltHr } = profile.runner;
  if (profile.zones === "max") return [0.5, 0.6, 0.7, 0.8, 0.9].map((share) => Math.round(maxHr * share)) as [number, number, number, number, number];
  return [0.65, 0.81, 0.9, 0.95, 1.0].map((share) => Math.round(ltHr * share)) as [number, number, number, number, number];
}

function steadyHr(runner: Runner, speed: number, ltSpeed: number): number {
  if (speed < 2.0) return runner.restHr + (runner.ltHr - runner.restHr) * 0.38;
  return Math.min(runner.maxHr - 2, runner.restHr + (runner.ltHr - runner.restHr) * Math.pow(speed / ltSpeed, 1.35));
}

function simulate(profile: Profile, spec: SessionSpec, ltSpeed: number, balance: number | null, random: () => number) {
  const { runner } = profile;
  const totalS = spec.segments.reduce((sum, segment) => sum + segment.durationS, 0);
  const streams = { timeS: [] as number[], distanceM: [] as number[], speedMps: [] as number[], heartRateBpm: [] as Array<number | null>, cadenceSpm: [] as number[], altitudeM: [] as number[], groundContactMs: [] as Array<number | null>, verticalOscillationMm: [] as Array<number | null>, verticalRatioPct: [] as Array<number | null>, stepLengthMm: [] as Array<number | null>, groundContactBalancePct: [] as Array<number | null>, powerW: [] as Array<number | null> };
  const segmentBounds: Array<{ startS: number; endS: number; segment: Segment }> = [];
  let hr = runner.restHr + 25;
  let distance = 0;
  let time = 0;
  const reps = spec.segments.filter((segment) => segment.kind === "rep").length;
  let repIndex = 0;
  const elevation = spec.elevationPerKm ?? 6 + random() * 6;
  for (const segment of spec.segments) {
    const startS = time;
    const fade = segment.kind === "rep" && reps > 1 ? 1 - ((spec.repFadePct ?? 0) / 100) * (repIndex / (reps - 1)) : 1;
    if (segment.kind === "rep") repIndex += 1;
    const segmentSpeed = ltSpeed * segment.speedFactor * fade * (0.985 + random() * 0.03);
    for (let second = 0; second < segment.durationS; second += 1) {
      const progress = time / totalS;
      const speed = Math.max(0.8, segmentSpeed * (1 + (random() - 0.5) * 0.05) * (segment.kind === "rep" && second < 8 ? 0.7 + second * 0.035 : 1));
      const drift = (runner.driftBpmPerHour * time) / 3600;
      const target = steadyHr(runner, segmentSpeed, ltSpeed) + drift + (segment.kind === "rep" ? (runner.ltHr - runner.restHr) * 0.04 : 0);
      const tau = target > hr ? 28 : 45;
      hr += (target - hr) / tau + (random() - 0.5) * 0.8;
      const late = Math.max(0, (progress - 0.66) / 0.34);
      const longEffort = totalS >= 50 * 60 ? 1 : totalS >= 30 * 60 ? 0.5 : 0.2;
      const cadence = segment.kind === "walk" ? 112 + random() * 6 : runner.cadenceAt3 + runner.cadenceSlope * (speed - 3) - runner.lateCadenceLoss * late * longEffort + (random() - 0.5) * 3;
      const gct = segment.kind === "walk" ? null : runner.gctAt3 - 42 * (speed - 3) + runner.lateGctGain * late * longEffort + (random() - 0.5) * 8;
      const oscillation = segment.kind === "walk" ? null : runner.oscillationAt3 - 3 * (speed - 3) + 3 * late * longEffort + (random() - 0.5) * 4;
      const stepMm = segment.kind === "walk" ? null : ((speed * 60) / cadence) * 1000;
      distance += speed;
      time += 1;
      streams.timeS.push(time);
      streams.distanceM.push(Math.round(distance * 10) / 10);
      streams.speedMps.push(Math.round(speed * 1000) / 1000);
      streams.heartRateBpm.push(spec.hrMissing ? null : Math.round(hr));
      streams.cadenceSpm.push(Math.round(cadence));
      streams.altitudeM.push(Math.round((80 + Math.sin(distance / 900) * (elevation * 4)) * 10) / 10);
      if (runner.dynamics) {
        streams.groundContactMs.push(gct == null ? null : Math.round(gct));
        streams.verticalOscillationMm.push(oscillation == null ? null : Math.round(oscillation));
        streams.verticalRatioPct.push(oscillation == null || stepMm == null ? null : Math.round((oscillation / stepMm) * 1000) / 10);
        streams.stepLengthMm.push(stepMm == null ? null : Math.round(stepMm));
        streams.groundContactBalancePct.push(balance == null || segment.kind === "walk" ? null : Math.round((balance + (random() - 0.5) * 0.8 + (balance - 50) * 0.3 * late) * 10) / 10);
        streams.powerW.push(runner.massKg == null || segment.kind === "walk" ? null : Math.round(runner.massKg * speed * 1.04 + (random() - 0.5) * 12));
      }
    }
    segmentBounds.push({ startS, endS: time, segment });
  }
  return { streams, segmentBounds, totalS, distanceM: distance };
}

function lapsOf(spec: SessionSpec, sim: ReturnType<typeof simulate>) {
  const { streams } = sim;
  const ranges: Array<[number, number, string]> = [];
  if (spec.laps === "segments") {
    for (const bound of sim.segmentBounds) ranges.push([bound.startS, bound.endS, "manual"]);
  } else {
    let start = 0;
    let nextKm = 1000;
    streams.distanceM.forEach((distance, index) => {
      if (distance >= nextKm) {
        ranges.push([start, index + 1, "distance"]);
        start = index + 1;
        nextKm += 1000;
      }
    });
    if (start < streams.timeS.length - 1) ranges.push([start, streams.timeS.length, "session_end"]);
  }
  return ranges.map(([from, to, trigger], index) => {
    const hr = streams.heartRateBpm.slice(from, to).filter((value): value is number => value != null);
    const distance = (streams.distanceM[to - 1] ?? 0) - (from > 0 ? streams.distanceM[from - 1] ?? 0 : 0);
    const cadence = streams.cadenceSpm.slice(from, to);
    return {
      index,
      startOffsetS: from,
      durationS: to - from,
      distanceM: Math.round(distance * 10) / 10,
      averageSpeedMps: Math.round((distance / (to - from)) * 1000) / 1000,
      averageHeartRateBpm: hr.length ? Math.round(hr.reduce((sum, value) => sum + value, 0) / hr.length) : null,
      maxHeartRateBpm: hr.length ? Math.max(...hr) : null,
      averageCadenceSpm: Math.round(cadence.reduce((sum, value) => sum + value, 0) / cadence.length),
      elevationGainM: null,
      trigger,
    };
  });
}

// ---------- Commandes ----------
async function create(ids: string[]) {
  const { getRegistry, runAs } = await import("@/lib/profiles/context");
  const { createActivityRepository } = await import("@/lib/db/repositories/activity-repository");
  const { createWellnessRepository } = await import("@/lib/db/repositories/wellness-repository");
  const { createAppStateRepository } = await import("@/lib/db/repositories/app-state-repository");
  const { createFeelingRepository } = await import("@/lib/db/repositories/feeling-repository");
  const { closeDbFor } = await import("@/lib/db/client");
  const { PROFILE_KEY } = await import("@/lib/sync/sync");
  const { GOAL_KEY, goalSchema } = await import("@/lib/goal/goal");
  const { GUESTS_WEEKLY_CAP_KEY } = await import("@/lib/server/quota");
  const registry = getRegistry();
  // Test seulement : plafond commun relevé pour que les profils fictifs ne bloquent pas l'essai.
  registry.setSetting(GUESTS_WEEKLY_CAP_KEY, 3_000_000);

  for (const profile of PROFILES.filter((entry) => !ids.length || ids.includes(entry.id))) {
    const member = { id: profile.id, name: profile.name, role: "guest" as const };
    if (!registry.find(profile.id)) registry.createGuest({ id: profile.id, name: profile.name, code: `fictif-${profile.id}-${Math.random().toString(36).slice(2, 12)}`, dailyTokenCap: null, weeklyTokenCap: null });
    closeDbFor(member);
    for (const suffix of ["", "-wal", "-shm"]) {
      const path = join(profilesDir, `${profile.id}.db${suffix}`);
      if (existsSync(path)) rmSync(path);
    }
    const random = rng(profile.seed);
    const start = addDays(TODAY, -profile.weeks * 7);
    let count = 0;
    runAs(member, () => {
      const activities = createActivityRepository();
      const state = createAppStateRepository();
      const feelings = createFeelingRepository();
      const floors = zonesOf(profile);
      state.set(PROFILE_KEY, {
        heartRateZones: { floors, maxHeartRateBpm: profile.runner.maxHr, lactateThresholdHeartRateBpm: profile.zones === "lthr" ? profile.runner.ltHr : null, method: profile.zones === "lthr" ? "lactate_threshold" : "percent_max_hr" },
        lactateThresholdSpeedMps: profile.watchThreshold ? Math.round(profile.runner.ltSpeedEnd * 1000) / 1000 : null,
      });
      if (profile.goal) state.set(GOAL_KEY, goalSchema.parse(profile.goal));
      const totalDays = profile.weeks * 7;
      const wellness = [];
      for (let index = -profile.historyWeeks * 7; index <= totalDays; index += 1) {
        const date = addDays(start, index);
        const weekday = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
        const week = Math.floor(index / 7);
        const share = Math.max(0, index / totalDays);
        const summaryOnly = index < 0;
        const ltSpeed = profile.runner.ltSpeedStart + (profile.runner.ltSpeedEnd - profile.runner.ltSpeedStart) * share;
        const balance = profile.runner.balanceStart == null || profile.runner.balanceEnd == null ? null : profile.runner.balanceStart + (profile.runner.balanceEnd - profile.runner.balanceStart) * share;
        const stressed = profile.wellness === "stressed" && index > totalDays - 6;
        if (profile.wellness !== "none" && !summaryOnly) {
          wellness.push({
            date,
            hrvLastNightMs: Math.round((stressed ? 46 : 62) + (random() - 0.5) * 8),
            hrvWeeklyAvgMs: stressed ? 52 : 61,
            hrvBaselineLowMs: 55,
            hrvBaselineHighMs: 70,
            hrvStatus: stressed ? "UNBALANCED" : "BALANCED",
            sleepDurationS: Math.round((stressed ? 5.6 : 7.3) * 3600 + (random() - 0.5) * 2400),
            sleepScore: stressed ? 55 : 78,
            restingHeartRateBpm: profile.runner.restHr + (stressed ? 6 : 0) + Math.round((random() - 0.5) * 3),
            vo2max: null,
          });
        }
        if (date > TODAY || (date === TODAY && profile.startHour > 9)) continue;
        // Historique ancien : le rythme des premières semaines de la période détaillée (avant toute blessure ou bloc final).
        const spec = profile.plan({ index: summaryOnly ? index + 7000 : index, weekday, week: summaryOnly ? Math.min(2, profile.weeks - 1) : week, weeks: profile.weeks, date, random });
        if (!spec) continue;
        const sim = simulate(profile, spec, ltSpeed, balance, random);
        const laps = lapsOf(spec, sim);
        const hrValues = sim.streams.heartRateBpm.filter((value): value is number => value != null);
        const zoneSeconds: [number, number, number, number, number] = [0, 0, 0, 0, 0];
        for (const value of hrValues) {
          const zone = floors.reduce((found, floor, zoneIndex) => (value >= floor ? zoneIndex : found), 0);
          zoneSeconds[zone] += 1;
        }
        const avgHr = hrValues.length ? hrValues.reduce((sum, value) => sum + value, 0) / hrValues.length : null;
        const reserve = avgHr ? (avgHr - profile.runner.restHr) / (profile.runner.maxHr - profile.runner.restHr) : 0.6;
        const load = Math.round((sim.totalS / 60) * reserve * Math.exp(1.92 * reserve) * 0.55);
        const hasReps = spec.segments.some((segment) => segment.kind === "rep");
        const sourceId = `${profile.seed}${date.replaceAll("-", "")}`;
        const startLocal = `${date}T${String(profile.startHour).padStart(2, "0")}:${String(Math.floor(random() * 50)).padStart(2, "0")}:00`;
        const startUtc = new Date(`${startLocal}-05:00`).toISOString();
        const cadences = sim.streams.cadenceSpm;
        const summary = {
          sourceId,
          name: spec.name,
          sport: "running" as const,
          sourceType: "running",
          startTimeUtc: startUtc,
          startTimeLocal: startLocal,
          distanceM: Math.round(sim.distanceM),
          movingTimeS: sim.totalS,
          elapsedTimeS: sim.totalS + Math.round(random() * 60),
          elevationGainM: Math.round((sim.distanceM / 1000) * (spec.elevationPerKm ?? 8)),
          averageSpeedMps: Math.round((sim.distanceM / sim.totalS) * 1000) / 1000,
          averageHeartRateBpm: avgHr ? Math.round(avgHr) : null,
          maxHeartRateBpm: hrValues.length ? Math.max(...hrValues) : null,
          averageCadenceSpm: Math.round(cadences.reduce((sum, value) => sum + value, 0) / cadences.length),
          trainingLoad: hrValues.length ? load : null,
          aerobicTrainingEffect: hrValues.length ? Math.min(5, Math.round((1.4 + load / 45) * 10) / 10) : null,
          anaerobicTrainingEffect: hrValues.length ? (hasReps ? Math.min(4.5, Math.round((1.5 + random() * 1.5) * 10) / 10) : Math.round(random() * 5) / 10) : null,
          // Étiquette de la montre selon l'intensité réelle (comme Garmin) : un tempo n'est pas « récupération ».
          trainingEffectLabel: hasReps ? "VO2MAX" : spec.name === "Tempo" ? "TEMPO" : avgHr != null && avgHr >= floors[3] ? "LACTATE_THRESHOLD" : avgHr != null && avgHr >= floors[2] && sim.totalS < 75 * 60 ? "TEMPO" : sim.totalS < 30 * 60 ? "RECOVERY" : "AEROBIC_BASE",
          hrTimeInZonesS: hrValues.length ? zoneSeconds : null,
          averageTemperatureC: 8,
          lapCount: laps.length,
        };
        const { inserted } = activities.upsertSummaries("garmin", [summary], () => (summaryOnly ? "skipped" : "pending"));
        const id = inserted[0] ?? `garmin:${sourceId}`;
        if (!summaryOnly) activities.saveDetail(id, { streams: sim.streams, laps });
        if (spec.feeling) feelings.save(id, spec.feeling);
        count += 1;
      }
      if (wellness.length) createWellnessRepository().upsert(wellness);
    });
    console.log(`${profile.id.padEnd(10)} ${profile.name.padEnd(8)} ${count} séances (${profile.weeks} semaines détaillées, ${profile.historyWeeks} en résumé)`);
  }
}

async function coach(ids: string[]) {
  const out = process.argv.find((arg) => arg.startsWith("--out="))?.slice(6);
  const sessions = Number(process.argv.find((arg) => arg.startsWith("--sessions="))?.slice(11) ?? 3);
  const skipOutlook = process.argv.includes("--no-outlook");
  if (!out) throw new Error("--out=<fichier.json> requis");
  const { runAs } = await import("@/lib/profiles/context");
  const { analyzeSession, getDashboard, loadContext } = await import("@/lib/server/analytics");
  const { outlookPayload, prepareOutlookCoach, prepareSessionCoach, sessionPayload } = await import("@/lib/server/coach-service");
  const results: unknown[] = [];
  for (const profile of PROFILES.filter((entry) => !ids.length || ids.includes(entry.id))) {
    const member = { id: profile.id, name: profile.name, role: "guest" as const };
    await runAs(member, async () => {
      const context = loadContext();
      const last = context.runs.slice(-sessions);
      for (const run of last) {
        const analysis = analyzeSession(run.id);
        if (!analysis) continue;
        const started = Date.now();
        const result = await prepareSessionCoach(analysis);
        console.log(`${profile.id} séance ${run.localDate} : ${result.status}${result.status === "error" ? ` (${result.kind})` : ""} en ${Math.round((Date.now() - started) / 1000)} s`);
        results.push({ profile: profile.id, name: profile.name, kind: "session", date: run.localDate, payload: sessionPayload(analysis), result });
        writeFileSync(out, JSON.stringify(results, null, 1));
      }
      if (skipOutlook) return;
      const dashboard = getDashboard();
      const started = Date.now();
      const result = await prepareOutlookCoach(dashboard);
      console.log(`${profile.id} conseil du jour : ${result.status}${result.status === "error" ? ` (${result.kind})` : ""} en ${Math.round((Date.now() - started) / 1000)} s`);
      results.push({ profile: profile.id, name: profile.name, kind: "outlook", suggestion: dashboard.suggestion.primary, payload: outlookPayload(dashboard), result });
      writeFileSync(out, JSON.stringify(results, null, 1));
    });
  }
}

/** Questions de persona posées au chat du coach (une par profil), pour juger les réponses comme le ferait le coureur. */
export const PERSONA_QUESTIONS: Record<string, string> = {
  fxlea: "Je ne comprends pas pourquoi tu me dis de ralentir, je me sens bien à 6:30. Je dois vraiment marcher ?",
  fxhugo: "Est-ce que 44 minutes sur 10 km c'est un objectif trop facile pour moi ?",
  fxnadia: "Il me faudrait des séances à allure marathon maintenant, non ? Comment tu les placerais ?",
  fxmarc: "Concrètement, je fais quoi cette semaine pour avoir une foulée moins lourde ?",
  fxines: "Mon équilibre gauche droite qui part à gauche, c'est grave ?",
  fxpaul: "Je n'arrive à courir qu'une fois par semaine, ça sert à quelque chose ?",
  fxclaire: "J'ai un peu mal au tibia en fin de sortie depuis deux jours, je continue comme prévu ?",
  fxyanis: "Ma course est le 20 décembre, je peux encore faire une grosse séance ce week-end ?",
};

async function chat(ids: string[]) {
  const out = process.argv.find((arg) => arg.startsWith("--out="))?.slice(6);
  if (!out) throw new Error("--out=<fichier.json> requis");
  const { runAs } = await import("@/lib/profiles/context");
  const { askCoach } = await import("@/lib/server/chat-service");
  const results: unknown[] = [];
  for (const profile of PROFILES.filter((entry) => !ids.length || ids.includes(entry.id))) {
    const question = PERSONA_QUESTIONS[profile.id];
    if (!question) continue;
    await runAs({ id: profile.id, name: profile.name, role: "guest" }, async () => {
      const result = await askCoach(question);
      const answer = result.messages.at(-1);
      console.log(`${profile.id} : ${result.error ? `ÉCHEC ${result.error.kind}` : "ok"}`);
      results.push({ profile: profile.id, name: profile.name, question, answer: answer?.role === "coach" ? answer.content : null, error: result.error });
      writeFileSync(out, JSON.stringify(results, null, 1));
    });
  }
}

/** Sans appel : ce que le moteur voit (type de séance, verdict, consignes, suggestion), pour vérifier les profils. */
async function inspect(ids: string[]) {
  const { runAs } = await import("@/lib/profiles/context");
  const { analyzeSession, getDashboard, loadContext } = await import("@/lib/server/analytics");
  const { sessionPayload } = await import("@/lib/server/coach-service");
  for (const profile of PROFILES.filter((entry) => !ids.length || ids.includes(entry.id))) {
    runAs({ id: profile.id, name: profile.name, role: "guest" }, () => {
      const context = loadContext();
      console.log(`\n=== ${profile.name} (${profile.id}) : ${context.runs.length} courses`);
      for (const run of context.runs.slice(-4)) {
        const analysis = analyzeSession(run.id);
        if (!analysis) continue;
        const payload = sessionPayload(analysis) as Record<string, unknown>;
        console.log(`- ${run.localDate} ${run.metrics.kind} · ${analysis.verdict.level} · consignes ${analysis.prescription.status === "ok" ? analysis.prescription.shouldHave.join(" | ") || "rien" : analysis.prescription.status}`);
        console.log(`  dynamique: ${JSON.stringify(payload.dynamique_de_course)} ${payload.tendance_foulee ? `tendance: ${JSON.stringify(payload.tendance_foulee)}` : ""}`);
        console.log(`  pistes: ${JSON.stringify(payload.pistes_a_cote ?? null)} causes: ${JSON.stringify(payload.causes_possibles)}`);
      }
      const dashboard = getDashboard();
      console.log(`  suggestion : ${dashboard.suggestion.primary.title} (${dashboard.suggestion.when.label}) — ${dashboard.suggestion.reason}`);
      console.log(`  options : ${(dashboard.suggestion.options ?? []).map((option) => option.title).join(" / ")}`);
    });
  }
}

const [command, ...rest] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
if (command === "create") void create(rest);
else if (command === "coach") void coach(rest);
else if (command === "inspect") void inspect(rest);
else if (command === "chat") void chat(rest);
else console.error("Commande : create | coach | inspect");
