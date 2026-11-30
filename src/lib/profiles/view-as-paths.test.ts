import { describe, expect, it } from "vitest";
import { viewAsWriteAllowed } from "./view-as-paths";

describe("« voir comme » : écritures permises", () => {
  it("sortie et bascule seulement sur le chemin exact ou un sous-chemin, pas un préfixe", () => {
    expect(viewAsWriteAllowed("/api/view-as")).toBe(true);
    expect(viewAsWriteAllowed("/api/session")).toBe(true);
    expect(viewAsWriteAllowed("/api/session/logout")).toBe(true);
    expect(viewAsWriteAllowed("/api/session-choice")).toBe(false);
    expect(viewAsWriteAllowed("/api/environment")).toBe(false);
  });

  it("relancer le coach pour l'invité est permis, rien d'autre", () => {
    expect(viewAsWriteAllowed("/api/activities/garmin%3A123/coach")).toBe(true);
    expect(viewAsWriteAllowed("/api/coach/outlook")).toBe(true);
    expect(viewAsWriteAllowed("/api/activities/garmin%3A123/feeling")).toBe(false);
    expect(viewAsWriteAllowed("/api/coach/chat")).toBe(false);
    expect(viewAsWriteAllowed("/api/goal")).toBe(false);
    expect(viewAsWriteAllowed("/api/sync")).toBe(false);
  });
});
