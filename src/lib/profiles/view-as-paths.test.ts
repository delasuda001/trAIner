import { describe, expect, it } from "vitest";
import { viewAsWriteAllowed } from "./view-as-paths";

describe("« voir comme » : écritures permises", () => {
  it("sortie et bascule seulement sur le chemin exact ou un sous-chemin, pas un préfixe", () => {
    expect(viewAsWriteAllowed("/api/view-as")).toBe(true);
    expect(viewAsWriteAllowed("/api/session")).toBe(true);
    expect(viewAsWriteAllowed("/api/session/logout")).toBe(true);
    expect(viewAsWriteAllowed("/api/session-other")).toBe(false);
    expect(viewAsWriteAllowed("/api/environment")).toBe(false);
  });

  it("les actions de son propre profil sont permises sur celui de l'invité", () => {
    for (const path of ["/api/activities/garmin%3A123/coach", "/api/coach/outlook", "/api/coach/regenerate", "/api/sync", "/api/session-choice", "/api/week-constraint", "/api/declared-runs", "/api/goal"]) {
      expect(viewAsWriteAllowed(path)).toBe(true);
    }
  });

  it("ce qui est personnel à l'invité reste fermé", () => {
    for (const path of ["/api/activities/garmin%3A123/feeling", "/api/coach/chat", "/api/feedback", "/api/view", "/api/kudos", "/api/tour", "/api/onboarding", "/api/settings", "/api/profiles", "/api/sync/extra", "/api/goal-x"]) {
      expect(viewAsWriteAllowed(path)).toBe(false);
    }
  });
});
