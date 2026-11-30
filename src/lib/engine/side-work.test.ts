import { describe, expect, it } from "vitest";
import type { ActivityMetrics } from "./activity-metrics";
import { sideWork } from "./side-work";

const values = (cadenceSpm: number, groundContactMs: number) => ({ cadenceSpm, groundContactMs, verticalOscillationMm: 90, verticalRatioPct: 8, stepLengthM: 1.2 });

function metrics(overrides: Partial<ActivityMetrics>): ActivityMetrics {
  return { version: 14, restingHeartRateUsed: 46, kind: "intervals_threshold", family: "intervals", structure: "intervals", mainSpeedMps: 4, mainHeartRateBpm: 165, halves: null, work: null, aerobic: null, zoneShares: null, elevationGainPerKm: 3, averageCadenceSpm: 175, blocks: null, dynamics: null, ...overrides } as ActivityMetrics;
}

describe("pistes à côté de la séance", () => {
  it("foulée qui se dégrade en fin d'effort : renforcement, gammes et lignes droites, cadence", () => {
    const items = sideWork({ metrics: metrics({ dynamics: { ...values(176, 240), basis: "reps", early: values(178, 232), late: values(173, 245) } as ActivityMetrics["dynamics"] }) });
    expect(items.map((item) => item.topic)).toEqual(["strength", "drills", "cadence"]);
    expect(items[0].text).toContain("2 séances de 15 à 20 min par semaine");
  });

  it("foulée stable et pas de baisse de fin : aucune piste, même avec un levier de volume (le lien à l'objectif le dit déjà)", () => {
    const stable = metrics({ dynamics: { ...values(176, 240), basis: "reps", early: values(176, 238), late: values(175, 241) } as ActivityMetrics["dynamics"] });
    expect(sideWork({ metrics: stable })).toEqual([]);
    expect(sideWork({ metrics: stable, goalLever: "volume" })).toEqual([]);
  });

  it("2e moitié plus rapide : jamais de piste de tenue", () => {
    const negative = metrics({ kind: "endurance", family: "long", structure: "continuous", halves: { first: { speedMps: 3, heartRateBpm: 140 }, second: { speedMps: 3.2, heartRateBpm: 142 }, fadePct: -6, driftPct: -3, fadeSPerKm: -20 } });
    expect(sideWork({ metrics: negative, goalLever: "frequency" })).toEqual([]);
  });

  it("répétitions courtes : une perte de 6 s/km est du bruit GPS, pas une piste", () => {
    const work = { reps: 10, averageDurationS: 30, averageSpeedMps: 5, fadeSPerKm: 6, fadePct: 2, paceSpreadSPerKm: 8 } as ActivityMetrics["work"];
    expect(sideWork({ metrics: metrics({ kind: "intervals_short", work }) })).toEqual([]);
  });

  it("perte en fin de série au-delà de ses comparables : tenue, puis volume si c'est le levier", () => {
    const work = { reps: 5, averageDurationS: 180, averageSpeedMps: 4.5, fadeSPerKm: 12, fadePct: 5, paceSpreadSPerKm: 14 } as ActivityMetrics["work"];
    const reference = { repSpeedMps: 4.5, repHeartRateBpm: 170, repSpreadSPerKm: 6, halvesFadeSPerKm: null };
    expect(sideWork({ metrics: metrics({ work }), reference, goalLever: "volume" }).map((item) => item.topic)).toEqual(["pacing", "volume"]);
    expect(sideWork({ metrics: metrics({ work }), reference: { ...reference, repSpreadSPerKm: 13 } })).toEqual([]);
  });
});
