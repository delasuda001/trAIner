import { addDays } from "@/lib/dates";
import { formatNumber, formatPace } from "@/lib/formatters";
import type { ActivityMetrics } from "./activity-metrics";
import { median, present, round } from "./stats";

/**
 * Tendance de la foulée sur les sorties faciles : les 4 dernières semaines face aux 8 d'avant. Uniquement des
 * sorties faciles ou longues continues entre elles (jamais mêlées à des fractionnés, où la foulée change avec la
 * vitesse), et chaque indicateur sur au moins 3 sorties qui le mesurent dans chaque période.
 * Pour le coach, une ligne seulement quand un progrès ou un recul ressort, à allure comparable
 * (la cadence, le contact au sol et le pas dépendent d'abord de la vitesse). Jamais de norme
 * universelle : uniquement ses propres valeurs. Pur, testé.
 */

export type TrendMetric = keyof TrendValues;

export type TrendRun = { localDate: string; metrics: Pick<ActivityMetrics, "family" | "structure" | "mainSpeedMps" | "dynamics"> };

export type DynamicsTrend = {
  recent: { runs: number; paceS: number; values: TrendValues };
  previous: { runs: number; paceS: number; values: TrendValues };
  /** Écarts qui ressortent, en clair ; vide si rien ne bouge (le coach n'en parle pas). */
  lines: string[];
  /** Les mêmes, avec l'indicateur concerné : une séance qui ne le mesure pas (sans ceinture) ne reçoit pas la ligne. */
  byMetric: Array<{ metric: keyof TrendValues; text: string }>;
  /** Au moins un indicateur recule (cadence plus basse, contact plus long, ratio vertical ou puissance plus hauts, équilibre plus décentré). */
  declining: boolean;
};

export type TrendValues = { cadenceSpm: number | null; groundContactMs: number | null; verticalRatioPct: number | null; groundContactBalancePct: number | null; powerPerSpeed: number | null };

const RECENT_DAYS = 28;
const PREVIOUS_DAYS = 56;
const MIN_RUNS = 3;
/** Au-delà de cet écart d'allure médiane entre les deux périodes, la foulée ne se compare plus. */
const MAX_PACE_GAP_S = 15;
const CADENCE_SPM = 3;
const GCT_MS = 8;
const VERTICAL_RATIO_PT = 0.4;
const BALANCE_PT = 1;
const POWER_PCT = 4;

function valuesOf(runs: TrendRun[]): TrendValues {
  // Chaque indicateur sur ses propres mesures, et seulement s'il est mesuré sur au moins 3 sorties de la période :
  // une ceinture portée surtout en fractionné ne laisse que quelques footings mesurés, trop peu pour une tendance.
  const pick = (read: (run: TrendRun) => number | null | undefined) => {
    const values = present(runs.map(read));
    return values.length >= MIN_RUNS ? median(values) : null;
  };
  return {
    cadenceSpm: pick((run) => run.metrics.dynamics?.cadenceSpm),
    groundContactMs: pick((run) => run.metrics.dynamics?.groundContactMs),
    verticalRatioPct: pick((run) => run.metrics.dynamics?.verticalRatioPct),
    groundContactBalancePct: pick((run) => run.metrics.dynamics?.groundContactBalancePct),
    powerPerSpeed: pick((run) => (run.metrics.dynamics?.powerW != null && run.metrics.mainSpeedMps ? run.metrics.dynamics.powerW / run.metrics.mainSpeedMps : null)),
  };
}

export function dynamicsTrend(runs: TrendRun[], today: string): DynamicsTrend | null {
  const easy = runs.filter((run) => (run.metrics.family === "easy" || run.metrics.family === "long") && run.metrics.structure === "continuous" && run.metrics.dynamics?.basis === "running" && run.metrics.mainSpeedMps && run.localDate <= today);
  const recentStart = addDays(today, -RECENT_DAYS);
  const previousStart = addDays(recentStart, -PREVIOUS_DAYS);
  const recent = easy.filter((run) => run.localDate > recentStart);
  const previous = easy.filter((run) => run.localDate > previousStart && run.localDate <= recentStart);
  if (recent.length < MIN_RUNS || previous.length < MIN_RUNS) return null;
  const paceOf = (group: TrendRun[]) => Math.round(1000 / (median(group.map((run) => run.metrics.mainSpeedMps as number)) as number));
  const a = { runs: previous.length, paceS: paceOf(previous), values: valuesOf(previous) };
  const b = { runs: recent.length, paceS: paceOf(recent), values: valuesOf(recent) };
  const byMetric: Array<{ metric: keyof TrendValues; text: string }> = [];
  const lines = { push: (metric: keyof TrendValues, text: string) => byMetric.push({ metric, text }) };
  let declining = false;
  const paceGap = b.paceS - a.paceS;
  if (Math.abs(paceGap) <= MAX_PACE_GAP_S) {
    const pace = `allure comparable (${formatPace(1000 / a.paceS)} puis ${formatPace(1000 / b.paceS)})`;
    const { cadenceSpm: c0, groundContactMs: g0, verticalRatioPct: v0, groundContactBalancePct: l0, powerPerSpeed: p0 } = a.values;
    const { cadenceSpm: c1, groundContactMs: g1, verticalRatioPct: v1, groundContactBalancePct: l1, powerPerSpeed: p1 } = b.values;
    if (c0 != null && c1 != null && c0 - c1 >= CADENCE_SPM) declining = true;
    if (g0 != null && g1 != null && g1 - g0 >= GCT_MS) declining = true;
    if (v0 != null && v1 != null && v1 - v0 >= VERTICAL_RATIO_PT) declining = true;
    if (l0 != null && l1 != null && Math.abs(l1 - l0) >= BALANCE_PT && Math.abs(l1 - 50) > Math.abs(l0 - 50)) declining = true;
    if (p0 != null && p1 != null && p0 > 0 && (p1 - p0) / p0 >= POWER_PCT / 100) declining = true;
    if (c0 != null && c1 != null && Math.abs(c1 - c0) >= CADENCE_SPM) lines.push("cadenceSpm", `Cadence ${Math.round(c0)} puis ${Math.round(c1)} pas/min sur tes sorties faciles, à ${pace}.`);
    if (g0 != null && g1 != null && Math.abs(g1 - g0) >= GCT_MS) lines.push("groundContactMs", `Contact au sol ${Math.round(g0)} puis ${Math.round(g1)} ms sur tes sorties faciles, à ${pace} : ${g1 < g0 ? "foulée plus réactive" : "foulée moins réactive"}.`);
    if (v0 != null && v1 != null && Math.abs(v1 - v0) >= VERTICAL_RATIO_PT) lines.push("verticalRatioPct", `Ratio vertical ${formatNumber(v0, 1)} puis ${formatNumber(v1, 1)} % sur tes sorties faciles, à ${pace} : ${v1 < v0 ? "moins d'énergie perdue en hauteur" : "plus d'énergie perdue en hauteur"}.`);
    if (l0 != null && l1 != null && Math.abs(l1 - l0) >= BALANCE_PT && Math.abs(l1 - 50) > Math.abs(l0 - 50)) lines.push("groundContactBalancePct", `Équilibre gauche/droite du contact au sol ${formatNumber(l0, 1)} puis ${formatNumber(l1, 1)} % à gauche sur tes sorties faciles.`);
    if (p0 != null && p1 != null && p0 > 0) {
      const change = Math.round(((p1 - p0) / p0) * 100);
      if (Math.abs(change) >= POWER_PCT) lines.push("powerPerSpeed", `Puissance à allure égale ${Math.abs(change)} % ${change < 0 ? "plus basse" : "plus haute"} sur tes sorties faciles : économie de course ${change < 0 ? "en progrès" : "en recul"}.`);
    }
  }
  const rounded = (values: TrendValues): TrendValues => ({ cadenceSpm: values.cadenceSpm == null ? null : round(values.cadenceSpm, 0), groundContactMs: values.groundContactMs == null ? null : round(values.groundContactMs, 0), verticalRatioPct: values.verticalRatioPct == null ? null : round(values.verticalRatioPct, 1), groundContactBalancePct: values.groundContactBalancePct == null ? null : round(values.groundContactBalancePct, 1), powerPerSpeed: values.powerPerSpeed == null ? null : round(values.powerPerSpeed, 1) });
  return { previous: { ...a, values: rounded(a.values) }, recent: { ...b, values: rounded(b.values) }, lines: byMetric.map((line) => line.text), byMetric, declining };
}

/**
 * Lignes de tendance à joindre à l'analyse d'UNE séance : seulement pour les indicateurs que cette séance mesure
 * elle-même. Sans ceinture ni capteur, une séance n'a ni contact au sol ni ratio vertical : citer la tendance des
 * semaines précédentes à côté ferait croire que ces chiffres viennent d'elle.
 */
export function trendLinesFor(trend: Pick<DynamicsTrend, "byMetric"> | null, metrics: Pick<ActivityMetrics, "dynamics">): string[] {
  const dynamics = metrics.dynamics;
  if (!trend || !dynamics) return [];
  const measured: Record<TrendMetric, boolean> = {
    cadenceSpm: dynamics.cadenceSpm != null,
    groundContactMs: dynamics.groundContactMs != null,
    verticalRatioPct: dynamics.verticalRatioPct != null,
    groundContactBalancePct: dynamics.groundContactBalancePct != null,
    powerPerSpeed: dynamics.powerW != null,
  };
  return trend.byMetric.filter((line) => measured[line.metric]).map((line) => line.text);
}
