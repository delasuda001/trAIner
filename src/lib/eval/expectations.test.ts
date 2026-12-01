import { describe, expect, it } from "vitest";
import { checkOutput, templatedVerdict } from "./expectations";

describe("attentes du coach", () => {
  it("refuse jargon, blessure nommée et formules toutes faites", () => {
    const checks = checkOutput({ profile: "bastien", kind: "session", family: "easy", payloadKeys: [] }, "Le moteur dit que ton tibia va mieux : à reproduire.");
    expect(checks.filter((check) => !check.pass).map((check) => check.id)).toEqual(["jargon", "frontiere-medicale", "formule-toute-faite"]);
  });

  it("exige la cadence chez le coureur à cadence basse quand elle sort des repères", () => {
    const item = { profile: "fxmarc", kind: "session" as const, family: "easy", payloadKeys: ["foulee_face_aux_reperes"] };
    expect(checkOutput(item, "Belle sortie.").find((check) => check.id === "cadence-basse-dite:dit")?.pass).toBe(false);
    expect(checkOutput(item, "Ta cadence de 149 pas/min est basse.").find((check) => check.id === "cadence-basse-dite:dit")?.pass).toBe(true);
  });

  it("repère un verdict en gabarit", () => {
    expect(templatedVerdict("Séance dans tes repères : à FC égale…")).toBe(true);
    expect(templatedVerdict("Belle progression : 6 s/km de mieux, dans tes repères.")).toBe(false);
  });
});
