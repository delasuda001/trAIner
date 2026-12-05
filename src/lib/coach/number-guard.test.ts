import { describe, expect, it } from "vitest";
import { allowedNumbers, findUnsupportedMultiples, findUnsupportedNumbers, findZoneContradictions } from "./number-guard";

describe("garde-fou des chiffres", () => {
  const payload = { allure: "4:10/km", fc: "168 bpm", ecart: "1,5 %", seances: [{ duree: "47:52" }], derive: "3,4 %" };
  const allowed = allowedNumbers(payload);

  it("accepte les chiffres présents, y compris arrondis", () => {
    expect(findUnsupportedNumbers("Répétitions à 4:10/km, 168 bpm, écart de 1,5 % puis 3 % de dérive, en 47:52.", allowed)).toEqual([]);
  });

  it("tolère les petits entiers de comptage", () => {
    expect(findUnsupportedNumbers("3 répétitions, 2e moitié, zone 4", allowed)).toEqual([]);
  });

  it("signale une allure ou une FC inventée", () => {
    expect(findUnsupportedNumbers("Vise 4:05/km à 172 bpm", allowed)).toEqual(["4:05", "172"]);
  });
});

describe("garde-fou des zones", () => {
  const zoneOf = (hr: number) => (hr >= 167 ? 5 : hr >= 159 ? 4 : hr >= 149 ? 3 : hr >= 128 ? 2 : 1);
  it("accepte une zone cohérente", () => {
    expect(findZoneContradictions("Répétition à 168 bpm (Z5), puis 165 bpm en Z4.", zoneOf)).toEqual([]);
  });
  it("rejette 165 bpm présenté en Z5", () => {
    expect(findZoneContradictions("La #1 à 165 bpm démarre déjà en Z5.", zoneOf)).toEqual(["165 bpm n'est pas en Z5"]);
  });
  it("accepte une FC dans une plage de zones", () => {
    expect(findZoneContradictions("Cible 149–166 bpm (Z3–Z4).", zoneOf)).toEqual([]);
    expect(findZoneContradictions("Cible 170 bpm (Z3–Z4).", zoneOf)).toEqual(["170 bpm n'est pas en Z3–Z4"]);
  });
});

describe("garde-fou des multiples", () => {
  const payload = { charge: "326, soit 1,4 fois la moyenne (234)", zones: "1,2 % de dérive" };
  it("accepte un ratio fourni tel quel", () => {
    expect(findUnsupportedMultiples("Ta charge vaut 1,4 fois ta moyenne.", payload)).toEqual([]);
  });
  it("rejette un ratio recalculé même si le nombre existe ailleurs", () => {
    expect(findUnsupportedMultiples("Charge à 1,2 fois la moyenne.", payload)).toEqual(["1,2 fois (ratio non fourni)"]);
  });
});

describe("findStateJudgements", () => {
  it("refuse un jugement d'état de la personne, garde les constats chiffrés", async () => {
    const { findStateJudgements } = await import("./number-guard");
    expect(findStateJudgements("Charge de 124, soit 0,4 fois votre moyenne : pas de hausse de charge, vous étiez frais.")).toHaveLength(1);
    expect(findStateJudgements("Tu es fatigué après cette semaine.")).toHaveLength(1);
    expect(findStateJudgements("VFC de 65 ms dans votre plage habituelle ; sommeil de 7 h 13.")).toEqual([]);
    expect(findStateJudgements("Un départ frais et facile, la fin aussi facile que le début.")).toEqual([]);
    expect(findStateJudgements("Profite de cette bonne forme pour la séance de jeudi.")).toHaveLength(1);
    expect(findStateJudgements("Ton corps n'était pas au top, un petit signe de fatigue.")).toHaveLength(2);
  });
});

describe("zones : FC voisines et bornes", () => {
  const zoneOf = (hr: number) => (hr >= 167 ? 5 : hr >= 159 ? 4 : hr >= 149 ? 3 : hr >= 135 ? 2 : 1);
  it("une zone écrite après une autre FC ne s'applique pas à la première", () => {
    expect(findZoneContradictions("170 bpm sur la #1, 163 bpm (Z4) sur la #5.", zoneOf)).toEqual([]);
    expect(findZoneContradictions("170 bpm sur la #1, 150 bpm (Z4) sur la #5.", zoneOf)).toEqual(["150 bpm n'est pas en Z4"]);
  });
  it("une borne de zone n'est pas la zone de la FC", () => {
    expect(findZoneContradictions("FC de 132 bpm, sous le plancher de Z2.", zoneOf)).toEqual([]);
    expect(findZoneContradictions("FC de 132 bpm (Z2).", zoneOf)).toEqual(["132 bpm n'est pas en Z2"]);
  });
});

describe("indicateurs de foulée absents de la séance", () => {
  it("refuse le contact au sol ou le ratio vertical d'une séance courue sans ceinture", async () => {
    const { findAbsentDynamics } = await import("./number-guard");
    expect(findAbsentDynamics("Contact au sol passé de 312 à 302 ms, ratio vertical de 8,7 à 8,2 %.", { groundContactMs: false, verticalRatioPct: false })).toHaveLength(2);
    expect(findAbsentDynamics("Contact au sol de 260 ms.", { groundContactMs: true })).toEqual([]);
    expect(findAbsentDynamics("Cadence 160 pas/min.", {})).toEqual([]);
  });
});
