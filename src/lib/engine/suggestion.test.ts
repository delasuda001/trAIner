import { describe, expect, it } from "vitest";
import { addDays } from "@/lib/dates";
import type { HeartRateZones } from "@/lib/source/types";
import type { LoadSummary } from "./load";
import type { RecoverySignals } from "./recovery";
import { detectComeback, pacingCue, strideWorkReason, suggestNextSession, type SuggestionInput, type SuggestionRun } from "./suggestion";

const today = "2026-11-15";
const zones: HeartRateZones = { floors: [110, 128, 149, 159, 167], maxHeartRateBpm: 189, lactateThresholdHeartRateBpm: 169, method: "LACTATE_THRESHOLD" };

const load: LoadSummary = { acute7d: 200, chronicWeekly28d: 200, ratio: 1, intensity28d: { low: 0.7, moderate: 0.15, high: 0.15, totalMinutes: 300 }, weeks: [], runsPerWeek8w: 1.5, runKmPerWeek8w: 15 };

function recovery(state: RecoverySignals["state"], flags: RecoverySignals["flags"] = []): RecoverySignals {
  const empty = { latest: null, latestDate: null, baseline: null, delta: null, series: [] };
  return { hrv: { ...empty, baselineLow: null, baselineHigh: null, status: null }, sleep: { ...empty, score: null, baselineScore: null }, restingHr: empty, flags, state };
}

function run(daysAgo: number, kind: SuggestionRun["kind"], family: SuggestionRun["family"], minutes = 50): SuggestionRun {
  return { localDate: addDays(today, -daysAgo), kind, family, movingTimeS: minutes * 60, aerobicTrainingEffect: family === "intervals" ? 4.2 : 2.8 };
}

function input(runs: SuggestionRun[], overrides: Partial<SuggestionInput> = {}): SuggestionInput {
  return { today, runs, zones, restingHeartRateBpm: 46, recentSpeedPerBeat: 0.03, easyHeartRateBpm: 135, lactateThresholdSpeedMps: 3.833, load, recovery: recovery("ok"), goal: null, ...overrides };
}

describe("suggestNextSession", () => {
  it("après un fractionné il y a 2 jours, propose de l'endurance en Z2 dès aujourd'hui", () => {
    const result = suggestNextSession(input([run(9, "endurance", "easy"), run(2, "intervals_vo2", "intervals", 48)]));
    expect(result.primary.type).toBe("endurance");
    expect(result.primary.target).toMatchObject({ zone: "Z2", heartRateLow: 130, heartRateHigh: 140 });
    // Allure centrée sur son allure mesurée à 135 bpm (0,03 × 89 = 2,67 m/s ≈ 6:15/km), ±8 s/km.
    const fast = 1000 / (result.primary.target?.paceFastMps ?? 1);
    const slow = 1000 / (result.primary.target?.paceSlowMps ?? 1);
    expect(Math.round(slow - fast)).toBe(16);
    expect(result.when.label).toBe("Aujourd'hui ou demain");
    expect(result.when.dates).toEqual([today, addDays(today, 1)]);
  });

  it("sans qualité depuis 8 jours, propose une séance au seuil calée sur l'allure seuil de la montre", () => {
    const result = suggestNextSession(input([run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")]));
    expect(result.primary.type).toBe("threshold");
    // FC d'un travail au seuil : FC seuil de la montre − 5 (les zones Garmin peuvent placer Z5 sous la FC seuil).
    expect(result.primary.target?.heartRateLow).toBe(164);
    // Même cible que les consignes de séance : seuil montre (4:21/km) de −3 à +4 s/km.
    expect(Math.round(1000 / (result.primary.target?.paceSlowMps ?? 1))).toBe(265);
  });

  it("alterne seuil et VO2max d'une séance de qualité à l'autre", () => {
    const result = suggestNextSession(input([run(10, "intervals_threshold", "intervals"), run(3, "endurance", "easy")]));
    expect(result.primary.type).toBe("vo2max");
  });

  it("propose une sortie longue quand la qualité est faite et qu'aucune longue n'a été courue depuis 2 semaines", () => {
    const result = suggestNextSession(input([run(20, "long", "long", 80), run(5, "intervals_threshold", "intervals"), run(3, "endurance", "easy")]));
    expect(result.primary.type).toBe("long");
    expect(result.primary.durationMin).toBeGreaterThanOrEqual(70);
  });

  it("après une longue coupure, propose une reprise facile", () => {
    expect(suggestNextSession(input([run(20, "endurance", "easy")])).primary.title).toBe("Reprise en endurance");
  });

  it("un signal du matin dégradé : la qualité reste, avec une alternative facile", () => {
    const result = suggestNextSession(input([run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")], { recovery: recovery("watch", ["hrv_low"]) }));
    expect(result.primary.type).toBe("threshold");
    expect(result.alternative?.type).toBe("recovery_run");
    expect(result.alternative?.reason).toContain("VFC");
  });

  it("plusieurs signaux du matin dégradés aujourd'hui : le footing facile passe devant, la qualité suit", () => {
    const result = suggestNextSession(input([run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")], { recovery: recovery("poor", ["hrv_low", "resting_hr_high"]) }));
    expect(result.primary.type).toBe("recovery_run");
    expect(result.reason).toContain("Ta VFC est sous ta plage habituelle et ta FC de repos est au-dessus de ta base");
    expect(result.alternative?.type).toBe("rest");
    expect(result.then?.type).toBe("threshold");
  });

  it("donne la séance d'après, cohérente avec 2 sorties par semaine", () => {
    const result = suggestNextSession(input([run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")]));
    expect(result.primary.type).toBe("threshold");
    // Décidée au jour où elle peut avoir lieu : plus de sortie longue depuis 14 jours, c'est son tour.
    expect(result.then?.type).toBe("long");
    expect(result.then && result.then.when.date > result.when.date).toBe(true);
  });

  it("place la séance sur un jour préféré et passe en spécifique à l'approche de la course", () => {
    const goal = { eventDate: addDays(today, 20), distanceKm: 10, targetPaceMps: 1000 / 260, runsPerWeek: 2, preferredDays: [2, 5] };
    const result = suggestNextSession(input([run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")], { goal }));
    expect(result.primary.type).toBe("specific");
    expect([2, 5]).toContain((new Date(`${result.when.date}T12:00:00Z`).getUTCDay() + 6) % 7);
  });

  it("affûte la dernière semaine avant la course", () => {
    const goal = { eventDate: addDays(today, 4), distanceKm: 10, targetPaceMps: 1000 / 260, runsPerWeek: 2, preferredDays: [] };
    expect(suggestNextSession(input([run(5, "endurance", "easy")], { goal })).primary.type).toBe("taper");
  });

  it("avec une seule sortie par semaine, alterne qualité et sortie longue", () => {
    const goal = { eventDate: null, distanceKm: null, targetPaceMps: null, runsPerWeek: 1, preferredDays: [] };
    expect(suggestNextSession(input([run(7, "intervals_threshold", "intervals")], { goal })).primary.type).toBe("long");
  });

  it("ne programme jamais plus d'une séance et respecte 48 h après une séance dure", () => {
    const result = suggestNextSession(input([run(1, "intervals_vo2", "intervals")]));
    expect(result.when.date).toBe(addDays(today, 1));
    expect(Object.keys(result.primary)).not.toContain("plan");
  });
});

describe("hausse de charge et suggestion", () => {
  const highLoad = { ...load, acute7d: 330, ratio: 1.6 };
  const runs = [run(12, "endurance", "easy"), run(4, "endurance", "easy")];
  const alert = (actionable: boolean) => ({ ratio: 1.6, ratioHigh: true, actionable, reasons: actionable ? ["VFC sous ta plage habituelle"] : [], typicalWeekLoad: 300 });

  it("ratio 1,6 non corroboré : la séance de qualité reste proposée", () => {
    expect(suggestNextSession(input(runs, { load: highLoad, loadAlert: alert(false) })).primary.type).not.toBe("endurance");
  });

  it("ratio 1,6 corroboré : séance facile, avec la raison", () => {
    const result = suggestNextSession(input(runs, { load: highLoad, loadAlert: alert(true) }));
    expect(result.primary.type).toBe("endurance");
    expect(result.reason).toBe("Ta semaine a été nettement plus chargée que d'habitude, et ta VFC est basse : on récupère avec une sortie facile.");
    expect(result.reason).not.toMatch(/fois|médiane|\d/);
    expect(result.reasonDetail).toMatch(/^Charge Garmin des 7 derniers jours : 1,6 fois ta moyenne/);
  });
});

describe("suggestion adaptée au rythme du coureur", () => {
  it("après une qualité il y a 2 jours : facile par défaut, qualité possible pour un coureur habitué à 48 h", () => {
    const runs = [run(9, "endurance", "easy"), run(8, "intervals_threshold", "intervals"), run(5, "endurance", "easy"), run(4, "endurance", "easy"), run(2, "intervals_vo2", "intervals", 48)];
    expect(suggestNextSession(input(runs)).primary.type).toBe("endurance");
    const habitual = suggestNextSession(input(runs, { rhythm: { qualitySpacingDays: 2, highLoadRatio: 1.3 } }));
    expect(habitual.when.date).toBe(today);
  });

  it("ratio 1,4 corroboré : sans effet au seuil 1,5, séance facile au seuil 1,3 d'un gros volume", () => {
    const runs = [run(12, "endurance", "easy"), run(4, "endurance", "easy")];
    const load14 = { ...load, acute7d: 280, ratio: 1.4 };
    const alert = { ratio: 1.4, ratioHigh: true, actionable: true, reasons: ["VFC sous ta plage habituelle"], typicalWeekLoad: 200 };
    expect(suggestNextSession(input(runs, { load: load14, loadAlert: alert })).primary.type).not.toBe("endurance");
    expect(suggestNextSession(input(runs, { load: load14, loadAlert: alert, rhythm: { qualitySpacingDays: 3, highLoadRatio: 1.3 } })).primary.type).toBe("endurance");
  });
});


describe("jour conseillé selon la semaine type", () => {
  // today = dimanche 15 novembre 2026.
  const weeks = [2, 3, 4, 5, 6];

  it("place la qualité sur son jour habituel (mardi), avec le lendemain en repli, et pas aujourd'hui", () => {
    const runs = [
      ...weeks.map((week) => run(5 + 7 * week, "intervals_threshold", "intervals")),
      ...weeks.map((week) => run(1 + 7 * week, "endurance", "easy")),
      run(12, "intervals_threshold", "intervals"),
      run(6, "long", "long", 90),
      run(1, "endurance", "easy"),
    ].sort((a, b) => a.localDate.localeCompare(b.localDate));
    const result = suggestNextSession(input(runs));
    expect(result.primary.type).toBe("vo2max");
    expect(result.when.dates).toEqual([addDays(today, 2), addDays(today, 3)]);
    expect(result.when.label).toBe("Mardi ou mercredi");
    // « Ensuite » vient après la fenêtre.
    expect(result.then && result.then.when.date > addDays(today, 3)).toBe(true);
  });

  it("jour habituel lointain : pas « aujourd'hui » s'il ne court jamais ce jour-là, son prochain jour de course habituel", () => {
    // Qualité le vendredi (à 5 jours) ; il court d'habitude le vendredi et le mercredi.
    const runs = [
      ...weeks.map((week) => run(2 + 7 * week, "intervals_threshold", "intervals")),
      ...weeks.map((week) => run(4 + 7 * week, "endurance", "easy")),
      run(9, "intervals_threshold", "intervals"),
      run(6, "long", "long", 90),
      run(4, "endurance", "easy"),
    ].sort((a, b) => a.localDate.localeCompare(b.localDate));
    const result = suggestNextSession(input(runs));
    expect(result.primary.type).toBe("vo2max");
    expect(result.when.dates).toEqual([addDays(today, 3), addDays(today, 4)]);
    expect(result.when.label).toBe("Mercredi ou jeudi");
    expect(result.when.flexible).toBeUndefined();
  });

  it("aujourd'hui reste proposé quand c'est un de ses jours habituels", () => {
    // Dimanche habituel (sorties des dimanches précédents).
    const runs = [...weeks.map((week) => run(7 * week, "endurance", "easy")), run(9, "intervals_threshold", "intervals"), run(3, "endurance", "easy")].sort((a, b) => a.localDate.localeCompare(b.localDate));
    const result = suggestNextSession(input(runs));
    expect(result.when.date).toBe(today);
  });

  it("dernière course il y a 10 jours et plus : pas de jour, reprise courte et facile « quand ça t'arrange »", () => {
    const runs = [...weeks.map((week) => run(2 + 7 * week, "endurance", "easy", 60)), run(12, "endurance", "easy", 60)];
    const result = suggestNextSession(input(runs));
    expect(result.primary).toMatchObject({ type: "endurance", title: "Reprise en endurance", durationMin: 40 });
    expect(result.when).toMatchObject({ flexible: true, dates: [], label: "Pour reprendre, quand ça t'arrange ces prochains jours" });
    expect(result.when.hint).toContain("garde-le");
    // « Ensuite » en écart, pas en date.
    expect(result.then?.when.label).toMatch(/^Au moins \d+ jours? après$/);
  });

  it("en semaine, la reprise vise « cette semaine »", () => {
    const monday = addDays(today, 1);
    const result = suggestNextSession(input([run(19, "endurance", "easy")], { today: monday }));
    expect(result.when.label).toBe("Pour reprendre, quand ça t'arrange cette semaine");
  });

  it("sans rythme (moins d'une sortie par semaine, aucun jour habituel, pas de programme) : pas de jour non plus", () => {
    const result = suggestNextSession(input([run(30, "endurance", "easy"), run(4, "endurance", "easy")], { load: { ...load, runsPerWeek8w: 0.5 } }));
    expect(result.when).toMatchObject({ flexible: true, dates: [], label: "Quand ça t'arrange ces prochains jours" });
  });

  it("programme en cours : la fenêtre datée reste, même à moins d'une sortie par semaine", () => {
    const plan = { runsPerWeek: 2, longRunKm: 13, longRunStep: false, longestKm: 13, lever: "le volume", race: "semi" };
    const result = suggestNextSession(input([run(30, "endurance", "easy"), run(4, "endurance", "easy")], { load: { ...load, runsPerWeek8w: 0.5 }, weekPlan: plan }));
    expect(result.when.flexible).toBeUndefined();
    expect(result.when.dates.length).toBeGreaterThan(0);
  });

  it("récupération dégradée : la séance dure glisse d'un jour, le plan B reste proposé", () => {
    const runs = [run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")];
    const ok = suggestNextSession(input(runs));
    const watch = suggestNextSession(input(runs, { recovery: recovery("watch", ["sleep_short"]) }));
    expect(watch.when.date).toBe(addDays(ok.when.date, 1));
    expect(watch.alternative?.type).toBe("recovery_run");
  });

  it("jours préférés imposés : pas de lendemain hors de ces jours", () => {
    const goal = { eventDate: null, distanceKm: null, targetPaceMps: null, runsPerWeek: 2, preferredDays: [1, 4] };
    const result = suggestNextSession(input([run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")], { goal }));
    expect(result.when.dates).toHaveLength(1);
    expect([1, 4]).toContain((new Date(`${result.when.date}T12:00:00Z`).getUTCDay() + 6) % 7);
  });

  it("une seule séance nommée, fenêtre de 2 jours consécutifs au plus", () => {
    for (const runs of [[run(3, "endurance", "easy")], [run(1, "intervals_vo2", "intervals")], weeks.map((week) => run(7 * week, "endurance", "easy"))]) {
      const result = suggestNextSession(input(runs));
      expect(result.when.dates.length).toBeLessThanOrEqual(2);
      if (result.when.dates.length === 2) expect(result.when.dates[1]).toBe(addDays(result.when.dates[0], 1));
    }
  });
});

describe("semaine type alignée sur le levier de l'objectif", () => {
  const plan = { runsPerWeek: 3, longRunKm: 13, longRunStep: true, longestKm: 11, lever: "la fréquence", race: "semi" };
  const withDistance = (entry: SuggestionRun, km: number): SuggestionRun => ({ ...entry, distanceM: km * 1000 });

  it("après la qualité : footing court au plus tôt (sans attendre le jour habituel), puis la sortie longue chiffrée en km", () => {
    const runs = [withDistance(run(13, "endurance", "easy", 70), 11), run(9, "intervals_short", "intervals", 34), withDistance(run(6, "endurance", "easy", 70), 11), run(0, "intervals_short", "intervals", 34)];
    const result = suggestNextSession(input(runs, { weekPlan: plan }));
    expect(result.primary).toMatchObject({ type: "endurance", title: "Footing facile : 35 min", durationMin: 35 });
    expect(result.when.dates).toEqual([addDays(today, 2), addDays(today, 3)]);
    expect(result.reason).toContain("ton levier principal est la fréquence : 3 sorties par semaine");
    expect(result.reason).toContain("si ton planning le permet");
    expect(result.then).toMatchObject({ type: "long", title: "Sortie longue : 13 km" });
    expect((result.then?.when.date ?? "") > addDays(today, 3)).toBe(true);
  });

  it("sans semaine type : comportement d'origine (endurance, pas de footing)", () => {
    const runs = [run(5, "intervals_short", "intervals", 34), run(0, "intervals_short", "intervals", 34)];
    expect(suggestNextSession(input(runs)).primary.title).toBe("Endurance fondamentale");
  });

  it("la sortie facile du samedi compte comme sortie longue ; la qualité revient après 5 jours", () => {
    const runs = [run(6, "intervals_threshold", "intervals", 48), run(4, "endurance", "easy", 35), withDistance(run(2, "endurance", "easy", 75), 11)];
    const withPlan = suggestNextSession(input(runs, { weekPlan: plan }));
    expect(["threshold", "vo2max"]).toContain(withPlan.primary.type);
    // Sans semaine type, la qualité attend 8 jours.
    expect(["threshold", "vo2max"]).not.toContain(suggestNextSession(input(runs)).primary.type);
  });

  it("sortie longue due : en km, durée estimée à l'allure facile, raison qui dit le palier", () => {
    const runs = [run(4, "intervals_threshold", "intervals", 48), run(2, "endurance", "easy", 35)];
    const result = suggestNextSession(input(runs, { weekPlan: plan }));
    expect(result.primary).toMatchObject({ type: "long", title: "Sortie longue : 13 km" });
    expect(result.primary.structure).toContain("ta plus longue des 8 dernières semaines : 11 km");
    expect(result.reason).toBe("Pour le semi, ton levier principal est la fréquence : ta plus longue sortie est tenue, elle gagne 2 km (13 km), en Z2.");
  });

  it("2 sorties par semaine, qualité faite la veille : la sortie longue d'abord, puis la qualité (pas deux faciles de suite)", () => {
    const two = { ...plan, runsPerWeek: 2, race: "10 km" };
    const runs = [withDistance(run(15, "endurance", "easy", 70), 11), run(8, "endurance", "easy", 45), run(1, "intervals_tempo", "intervals", 35)];
    const result = suggestNextSession(input(runs, { weekPlan: two }));
    expect(result.primary).toMatchObject({ type: "long", title: "Sortie longue : 13 km" });
    expect(result.reason).toContain("avec 2 sorties par semaine : une de qualité, une longue");
    expect(["threshold", "vo2max"]).toContain(result.then?.type);
  });
});

describe("débutant : ni seuil ni VO2max", () => {
  const beginnerRuns = [run(18, "endurance", "easy", 30), run(14, "endurance", "easy", 40), run(11, "endurance", "easy", 32), run(7, "endurance", "easy", 42), run(4, "endurance", "easy", 33)];
  it("même situation qu'un seuil chez un coureur confirmé : une sortie un peu plus longue après une sortie courte, en aisance", () => {
    expect(suggestNextSession(input(beginnerRuns)).primary.type).toBe("threshold");
    const result = suggestNextSession(input(beginnerRuns, { beginner: true }));
    expect(result.primary).toMatchObject({ type: "long", title: "Sortie un peu plus longue", durationMin: 50 });
    expect(result.primary.target?.zone).toBe("Z2");
    expect(result.then?.type).toBe("endurance");
  });
  it("après sa plus longue : une sortie ludique (accélérations, fartlek ou progressif), jamais une séance dure", () => {
    const result = suggestNextSession(input([...beginnerRuns, run(2, "endurance", "easy", 45)], { beginner: true }));
    expect(["Footing + accélérations", "Fartlek ludique", "Footing progressif"]).toContain(result.primary.title);
    expect(result.primary.type).toBe("endurance");
    expect(result.reason).toContain("Le seuil et la VO2max viendront plus tard");
    expect(result.then?.type).not.toMatch(/threshold|vo2max/);
  });
});

describe("consigne d'allure des fractionnés", () => {
  it("répétitions courtes : l'allure guide, départ côté lent, ajustement, FC seulement en repère", () => {
    const cue = pacingCue({ zone: "Z5", heartRateLow: 179, heartRateHigh: 186, paceFastMps: 1000 / 289, paceSlowMps: 1000 / 295 }, 3);
    expect(cue).toContain("l'allure, 4:55/km à 4:49/km");
    expect(cue).toContain("1re répétition");
    expect(cue).toContain("ralentis de 5 s/km");
    expect(cue).toContain("monte en retard");
  });

  it("sans allure de référence : consigne de départ prudente, pas de FC à suivre", () => {
    expect(pacingCue({ zone: "Z5", heartRateLow: 154, heartRateHigh: 164, paceFastMps: null, paceSlowMps: null }, 3)).toContain("Sans allure de référence fiable");
  });
});

describe("contrainte de la semaine dite au coach", () => {
  // 2026-11-18 est un mercredi ; la semaine commence le lundi 16.
  const wednesday = "2026-11-18";
  const runs = [{ localDate: "2026-11-09", kind: "endurance" as const, family: "easy" as const, movingTimeS: 3000, aerobicTrainingEffect: 2.8 }, { localDate: "2026-11-16", kind: "endurance" as const, family: "easy" as const, movingTimeS: 3000, aerobicTrainingEffect: 2.8 }];

  it("jours indisponibles : la séance glisse au premier jour possible, et la raison le dit", () => {
    const free = suggestNextSession(input(runs, { today: wednesday }));
    const blocked = suggestNextSession(input(runs, { today: wednesday, weekConstraint: { weekStart: "2026-11-16", runsThisWeek: null, unavailableDays: [2, 3] } }));
    expect(free.when.date).toBe(wednesday);
    expect(blocked.when.date).toBe("2026-11-20");
    expect(blocked.reason).toContain("pas mercredi ni jeudi");
  });

  it("sorties de la semaine déjà faites : la proposition passe à lundi prochain", () => {
    const result = suggestNextSession(input(runs, { today: wednesday, weekConstraint: { weekStart: "2026-11-16", runsThisWeek: 1, unavailableDays: [] } }));
    expect(result.when.date).toBe("2026-11-23");
    expect(result.reason).toContain("1 sortie possible");
  });

  it("contrainte d'une autre semaine : ignorée", () => {
    const result = suggestNextSession(input(runs, { today: wednesday, weekConstraint: { weekStart: "2026-11-09", runsThisWeek: 1, unavailableDays: [2] } }));
    expect(result.when.date).toBe(wednesday);
  });
});

describe("plans B et C", () => {
  it("seuil : deux options d'intensité, bénéfice estimé, allures reprises ; repos ou course : aucune", () => {
    const result = suggestNextSession(input([run(12, "intervals_vo2", "intervals"), run(4, "endurance", "easy")]));
    expect(result.primary.type).toBe("threshold");
    expect(result.options.map((option) => [option.key, option.role, option.benefit])).toEqual([["fartlek_seuil", "intensity", 0.85], ["tempo", "intensity", 0.8]]);
    expect(result.chosen).toBeNull();
  });

  it("endurance : options aérobies ; le vélo ne compte pas comme sortie et la suite peut venir plus tôt", () => {
    const runs = [run(9, "intervals_vo2", "intervals"), run(2, "intervals_threshold", "intervals")];
    const base = suggestNextSession(input(runs));
    expect(base.primary.type).toBe("endurance");
    expect(base.options.map((option) => option.key)).toEqual(["footing_lignes", "velo"]);
    const bike = suggestNextSession(input(runs, { chosenOption: "velo" }));
    expect(bike.chosen).toBe("velo");
    expect(bike.then).not.toBeNull();
    expect(suggestNextSession(input(runs, { chosenOption: "inconnue" })).chosen).toBeNull();
  });

  it("foulée à travailler (données) : footing + gammes en premier, côtes orientées foulée ; sinon rien de plus", () => {
    const runs = [run(9, "intervals_vo2", "intervals"), run(2, "intervals_threshold", "intervals")];
    const reason = strideWorkReason({ strideFatigueSessions: 2, trendDecline: false, goalText: "" });
    expect(reason).toContain("2 séances");
    const withStride = suggestNextSession(input(runs, { strideWork: reason }));
    expect(withStride.options.map((option) => option.key)).toEqual(["footing_gammes", "velo"]);
    expect(withStride.options[0].running).toBe(true);
    expect(withStride.options[0].note).toContain("2 séances");
    expect(strideWorkReason({ strideFatigueSessions: 1, trendDecline: false, goalText: "5 km sub 19" })).toBeNull();
    expect(strideWorkReason({ strideFatigueSessions: 0, trendDecline: true, goalText: "" })).toContain("recule");
    expect(strideWorkReason({ strideFatigueSessions: 0, trendDecline: false, goalText: "améliorer ma dynamique de course" })).toContain("objectif");
  });
});

describe("reprise après une coupure", () => {
  it("repère une coupure de 3 semaines ou plus terminée il y a moins de 3 semaines", () => {
    const dates = ["2026-09-01", "2026-09-05", "2026-11-02", "2026-11-05", "2026-11-09"];
    // 58 jours de coupure : 44 jours d'endurance seule (les trois quarts).
    expect(detectComeback(dates, today)).toEqual({ returnDate: "2026-11-02", gapDays: 58, easyDays: 44 });
    expect(detectComeback(dates, "2026-12-10")).not.toBeNull();
    expect(detectComeback(dates, "2026-12-16")).toBeNull();
    // Coupure de 3 semaines : 3 semaines d'endurance.
    expect(detectComeback(["2026-10-01", "2026-10-22", "2026-10-25"], "2026-11-15")).toBeNull();
    expect(detectComeback(["2026-10-01", "2026-10-22", "2026-10-25"], "2026-11-10")).toMatchObject({ easyDays: 21 });
    expect(detectComeback(["2026-11-01", "2026-11-05", "2026-11-09"], today)).toBeNull();
  });

  it("pendant la reprise : endurance seule, la plus longue sortie depuis la reprise + 5 min, même sans qualité récente", () => {
    const runs = [run(13, "recovery", "easy", 24), run(10, "endurance", "easy", 30), run(3, "endurance", "easy", 30)];
    const result = suggestNextSession(input(runs, { comeback: { returnDate: addDays(today, -13), gapDays: 56, easyDays: 42 } }));
    expect(result.primary.type).toBe("endurance");
    expect(result.primary.title).toBe("Reprise en endurance");
    expect(result.primary.durationMin).toBe(35);
    expect(result.reason).toContain("après 8 semaines sans courir : encore 4 semaines d'endurance seule");
    expect(result.then?.type).toBe("endurance");
  });

  it("cadence basse sur 2 sorties faciles : raison du travail de foulée", () => {
    expect(strideWorkReason({ strideFatigueSessions: 0, trendDecline: false, goalText: "", lowCadenceSessions: 2 })).toContain("ta cadence est basse sur 2 sorties faciles");
  });
});

describe("cible des footings", () => {
  it("footings habituels sous le plancher de Z2 : la cible reste sur son effort habituel", () => {
    const result = suggestNextSession(input([run(9, "endurance", "easy"), run(2, "intervals_vo2", "intervals", 48)], { easyHeartRateBpm: 120 }));
    expect(result.primary.target).toMatchObject({ zone: "Z1–Z2", heartRateLow: 115, heartRateHigh: 125 });
  });
});


describe("coupure courte", () => {
  it("12 jours sans courir pour qui court 2 fois par semaine : reprise facile à sa durée habituelle", () => {
    const result = suggestNextSession(input([run(30, "endurance", "easy"), run(20, "intervals_vo2", "intervals"), run(12, "endurance", "easy")], { load: { ...load, runsPerWeek8w: 2 } }));
    expect(result.primary.title).toBe("Reprise en endurance");
    expect(result.reason).toContain("Ta dernière course date de 12 jours");
  });

  it("un coureur qui court tous les 10 jours d'habitude : pas de reprise forcée", () => {
    const result = suggestNextSession(input([run(30, "endurance", "easy"), run(20, "endurance", "easy"), run(11, "endurance", "easy")], { load: { ...load, runsPerWeek8w: 0.7 } }));
    expect(result.primary.title).not.toBe("Reprise en endurance");
  });
});
