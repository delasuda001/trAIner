import { describe, expect, it } from "vitest";
import { dynamicsTrend, type TrendRun } from "./dynamics-trend";
import { readDynamics } from "./dynamics-reading";
import type { ActivityMetrics } from "./activity-metrics";
import type { ComparisonDeltas } from "./comparable";

const values = (cadenceSpm: number, groundContactMs: number, extra: Partial<{ groundContactBalancePct: number; powerW: number }> = {}) => ({ cadenceSpm, groundContactMs, verticalOscillationMm: 90, verticalRatioPct: 7, stepLengthM: 1, ...extra });

function easyRun(localDate: string, cadence: number, gct: number, speed = 2.6, extra: Partial<{ groundContactBalancePct: number; powerW: number }> = {}): TrendRun {
  const dynamics = { ...values(cadence, gct, extra), basis: "running" as const, early: values(cadence, gct, extra), late: values(cadence, gct, extra) };
  return { localDate, metrics: { family: "easy", structure: "continuous", mainSpeedMps: speed, dynamics } };
}

describe("tendance de la foulée sur les sorties faciles", () => {
  it("cadence en hausse à allure comparable : une ligne", () => {
    const runs = [easyRun("2026-09-10", 160, 270), easyRun("2026-09-20", 161, 270), easyRun("2026-10-10", 160, 268), easyRun("2026-11-10", 166, 266), easyRun("2026-11-18", 165, 268), easyRun("2026-11-25", 166, 266)];
    const trend = dynamicsTrend(runs, "2026-11-30");
    expect(trend?.lines).toEqual(["Cadence 160 puis 166 pas/min sur tes sorties faciles, à allure comparable (6:25/km puis 6:25/km)."]);
  });

  it("rien qui bouge, trop peu de sorties ou allure trop différente : aucune ligne", () => {
    const stable = [easyRun("2026-09-10", 160, 270), easyRun("2026-09-20", 161, 270), easyRun("2026-10-10", 160, 268), easyRun("2026-11-10", 161, 269), easyRun("2026-11-18", 160, 270), easyRun("2026-11-25", 161, 268)];
    expect(dynamicsTrend(stable, "2026-11-30")?.lines).toEqual([]);
    expect(dynamicsTrend(stable.slice(0, 4), "2026-11-30")).toBeNull();
    const faster = [...stable.slice(0, 3), easyRun("2026-11-10", 170, 240, 3), easyRun("2026-11-18", 170, 240, 3), easyRun("2026-11-25", 170, 240, 3)];
    expect(dynamicsTrend(faster, "2026-11-30")?.lines).toEqual([]);
  });

  it("puissance à allure égale en baisse : économie en progrès", () => {
    const runs = [easyRun("2026-09-10", 160, 270, 2.6, { powerW: 260 }), easyRun("2026-09-20", 160, 270, 2.6, { powerW: 262 }), easyRun("2026-10-10", 160, 270, 2.6, { powerW: 260 }), easyRun("2026-11-10", 160, 270, 2.6, { powerW: 245 }), easyRun("2026-11-18", 160, 270, 2.6, { powerW: 246 }), easyRun("2026-11-25", 160, 270, 2.6, { powerW: 244 })];
    expect(dynamicsTrend(runs, "2026-11-30")?.lines[0]).toContain("6 % plus basse");
  });
});

describe("lecture de la dynamique d'une séance : équilibre et puissance", () => {
  const metrics = (extra: Partial<{ groundContactBalancePct: number; powerW: number }>): ActivityMetrics => ({ family: "easy", structure: "continuous", mainSpeedMps: 2.6, work: null, dynamics: { ...values(160, 270, extra), basis: "running", early: values(160, 270, extra), late: values(160, 270, extra) } }) as unknown as ActivityMetrics;
  const deltas = (extra: Partial<{ groundContactBalancePct: number }>, powerPerSpeed: number | null = null) => ({ dynamicsReference: { count: 3, values: values(160, 270, extra), powerPerSpeed } }) as unknown as ComparisonDeltas;

  it("équilibre décentré et différent de ses comparables : signalé comme un fait", () => {
    expect(readDynamics(metrics({ groundContactBalancePct: 52.1 }), deltas({ groundContactBalancePct: 50.3 }))).toContain("Équilibre gauche/droite du contact au sol : 52,1 % à gauche, contre 50,3 % à gauche sur tes séances comparables.");
    expect(readDynamics(metrics({ groundContactBalancePct: 50.9 }), deltas({ groundContactBalancePct: 49.6 })).join(" ")).not.toContain("Équilibre");
  });

  it("puissance à allure égale nettement plus basse que les comparables : foulée plus économique", () => {
    expect(readDynamics(metrics({ powerW: 250 }), deltas({}, 100)).join(" ")).toContain("4 % de watts en moins à allure égale");
    expect(readDynamics(metrics({ powerW: 258 }), deltas({}, 100)).join(" ")).not.toContain("Puissance");
  });
});

describe("tendance jointe à une séance", () => {
  it("ne garde que les indicateurs mesurés par la séance (sans ceinture : cadence seulement)", async () => {
    const { trendLinesFor } = await import("./dynamics-trend");
    const trend = { byMetric: [{ metric: "cadenceSpm" as const, text: "Cadence 158 puis 162 pas/min." }, { metric: "groundContactMs" as const, text: "Contact au sol 312 puis 302 ms." }] };
    const withoutPod = { dynamics: { cadenceSpm: 160, groundContactMs: null, verticalOscillationMm: null, verticalRatioPct: null, stepLengthM: null, basis: "running" as const, early: { cadenceSpm: 160, groundContactMs: null, verticalOscillationMm: null, verticalRatioPct: null, stepLengthM: null }, late: { cadenceSpm: 159, groundContactMs: null, verticalOscillationMm: null, verticalRatioPct: null, stepLengthM: null } } };
    expect(trendLinesFor(trend, withoutPod)).toEqual(["Cadence 158 puis 162 pas/min."]);
    expect(trendLinesFor(trend, { dynamics: null })).toEqual([]);
  });
});

describe("tendance : indicateur peu mesuré", () => {
  it("contact au sol mesuré sur 2 footings seulement (ceinture portée surtout en fractionné) : pas de ligne", async () => {
    const { dynamicsTrend } = await import("./dynamics-trend");
    const today = "2026-11-30";
    const run = (daysAgo: number, gct: number | null) => {
      const date = new Date(Date.parse(`${today}T12:00:00Z`) - daysAgo * 86_400_000).toISOString().slice(0, 10);
      const values = { cadenceSpm: 160, groundContactMs: gct, verticalOscillationMm: null, verticalRatioPct: null, stepLengthM: null };
      return { localDate: date, metrics: { family: "easy" as const, structure: "continuous" as const, mainSpeedMps: 2.7, dynamics: { ...values, basis: "running" as const, early: values, late: values } } };
    };
    const runs = [run(70, 300), run(60, null), run(50, null), run(40, null), run(20, 280), run(15, null), run(10, null), run(5, null)];
    const trend = dynamicsTrend(runs, today);
    expect(trend?.byMetric.some((line) => line.metric === "groundContactMs")).toBe(false);
  });
});
