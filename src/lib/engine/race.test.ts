import { describe, expect, it } from "vitest";
import { raceVerdict, recognizeRace, type RaceRun } from "./race";

const run = (over: Partial<RaceRun> = {}): RaceRun => ({
  id: "a", localDate: "2026-04-03", distanceM: 21_290, movingTimeS: 5907, elapsedTimeS: 5912, aerobicTrainingEffect: 5,
  metrics: { structure: "continuous", zoneShares: [0, 0.05, 0.2, 0.5, 0.25] }, ...over,
});

describe("course reconnue", () => {
  it("semi couru à fond : reconnu, chrono ramené à la distance officielle", () => {
    const race = recognizeRace(run());
    expect(race?.label).toBe("semi");
    expect(race?.timeS).toBe(Math.round((5912 * 21.0975) / 21.29));
  });

  it("semi en endurance (effet d'entraînement modéré) : pas une course", () => {
    expect(recognizeRace(run({ aerobicTrainingEffect: 3.7, metrics: { structure: "continuous", zoneShares: [0.2, 0.7, 0.1, 0, 0] } }))).toBeNull();
  });

  it("fractionné sur 10 km, ou distance hors course : pas une course", () => {
    expect(recognizeRace(run({ distanceM: 10_100, metrics: { structure: "intervals", zoneShares: null } }))).toBeNull();
    expect(recognizeRace(run({ distanceM: 15_000 }))).toBeNull();
  });

  it("10 km surtout en Z4–Z5 sans effet d'entraînement relevé : course", () => {
    expect(recognizeRace(run({ distanceM: 10_050, movingTimeS: 2700, elapsedTimeS: null, aerobicTrainingEffect: null, metrics: { structure: "continuous", zoneShares: [0, 0, 0.3, 0.5, 0.2] } }))?.label).toBe("10 km");
  });

  it("verdict : face à la meilleure course, jamais « en dessous » quand c'est plus lent", () => {
    const race = { label: "semi", name: "semi-marathon", distanceKm: 21.0975, timeS: 5800 };
    const faster = raceVerdict(race, [{ localDate: "2025-04-01", race: { ...race, timeS: 5930 } }], []);
    expect(faster.level).toBe("above");
    expect(faster.headline).toContain("2 min 10 s plus vite");
    const slower = raceVerdict(race, [{ localDate: "2025-04-01", race: { ...race, timeS: 5600 } }], []);
    expect(slower.level).toBe("in_line");
    expect(slower.toWork).toBeNull();
    expect(raceVerdict(race, [], []).level).toBe("no_reference");
  });
});
