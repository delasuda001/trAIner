import { describe, expect, it } from "vitest";
import { addDays } from "@/lib/dates";
import { detectLevel } from "./athlete-level";

const today = "2026-11-30";

describe("niveau déduit des données", () => {
  it("historique court sans séance structurée : débutant", () => {
    const runs = Array.from({ length: 30 }, (_, index) => ({ localDate: addDays(today, -index * 3), distanceM: 5000, family: "easy" }));
    expect(detectLevel(runs.reverse(), today).level).toBe("beginner");
  });

  it("historique court mais fractionnés et volume réguliers (montre récente) : pas débutant", () => {
    const runs = Array.from({ length: 48 }, (_, index) => ({ localDate: addDays(today, -index * 2), distanceM: 9000, family: index % 4 === 0 ? "intervals" : "easy" }));
    expect(detectLevel(runs.reverse(), today).level).not.toBe("beginner");
  });
});
