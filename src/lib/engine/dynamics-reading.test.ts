import { describe, expect, it } from "vitest";
import type { ActivityMetrics } from "./activity-metrics";
import { strideAgainstReferences, strideReferenceLines } from "./dynamics-reading";
import { sideWork } from "./side-work";

const values = (cadenceSpm: number, groundContactMs: number, verticalRatioPct = 8) => ({ cadenceSpm, groundContactMs, verticalOscillationMm: 95, verticalRatioPct, stepLengthM: 1.1 });

function easyRun(cadenceSpm: number, groundContactMs: number, verticalRatioPct = 8, overrides: Partial<ActivityMetrics> = {}): ActivityMetrics {
  return { version: 15, restingHeartRateUsed: 55, kind: "endurance", family: "easy", structure: "continuous", mainSpeedMps: 2.8, mainHeartRateBpm: 140, halves: null, work: null, aerobic: null, zoneShares: null, elevationGainPerKm: 3, averageCadenceSpm: cadenceSpm, blocks: null, dynamics: { ...values(cadenceSpm, groundContactMs, verticalRatioPct), basis: "running", early: values(cadenceSpm, groundContactMs, verticalRatioPct), late: values(cadenceSpm, groundContactMs, verticalRatioPct) }, ...overrides } as ActivityMetrics;
}

describe("foulée face aux repères courants", () => {
  it("cadence basse, contact long, ratio vertical haut : dit franchement, avec une cible progressive de +5 %", () => {
    const lines = strideAgainstReferences(easyRun(150, 300, 9.8));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Cadence 150 pas/min : basse");
    expect(lines[0]).toContain("Cible progressive : 158 pas/min (+5 %)");
    expect(lines[1]).toContain("Contact au sol 300 ms");
    expect(lines[2]).toContain("Ratio vertical 9,8 %");
  });

  it("foulée dans les repères : rien ; contact long seul à cadence correcte (allure lente) : rien non plus", () => {
    expect(strideAgainstReferences(easyRun(168, 250))).toEqual([]);
    expect(strideAgainstReferences(easyRun(162, 305, 9.4))).toEqual([]);
  });

  it("fractionné : ne se juge pas sur ces repères (la cadence dépend de la vitesse)", () => {
    expect(strideAgainstReferences(easyRun(150, 300, 9.8, { family: "intervals", structure: "intervals", kind: "intervals_vo2" }))).toEqual([]);
  });

  it("cadence basse en endurance : la piste de cadence passe en premier, avec les gammes", () => {
    const topics = sideWork({ metrics: easyRun(150, 300) }).map((item) => item.topic);
    expect(topics).toEqual(["cadence", "drills"]);
    expect(sideWork({ metrics: easyRun(150, 300) })[0].text).toContain("158 pas/min");
  });

  it("équilibre gauche/droite nettement décentré : dit comme un fait, avec du renforcement", () => {
    const run = easyRun(170, 240);
    const decentred = { ...run, dynamics: { ...(run.dynamics as NonNullable<ActivityMetrics["dynamics"]>), groundContactBalancePct: 53.4 } };
    expect(strideReferenceLines(decentred)[0]).toContain("53,4 % à gauche, nettement décentré");
    expect(strideReferenceLines({ ...decentred, dynamics: { ...(decentred.dynamics as NonNullable<ActivityMetrics["dynamics"]>), groundContactBalancePct: 51.2 } })).toEqual([]);
  });
});
