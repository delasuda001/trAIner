import { z } from "zod";
import { INTERVAL_INTENSITY_LABELS, paceSeconds, SESSION_KIND_LABELS, sessionTitle, type ActivityMetrics, type DynamicsValues } from "@/lib/engine/activity-metrics";
import type { ComparisonDeltas } from "@/lib/engine/comparable";
import { readDynamics, strideReferenceLines } from "@/lib/engine/dynamics-reading";
import { comparableReference, paceReferenceSentence, SHORT_REP_S, type Prescription, type PrescriptionTarget } from "@/lib/engine/prescription";
import { VERDICT_LABELS, type SessionVerdict } from "@/lib/engine/verdict";
import { thresholdAtZ4Z5Boundary, ZONE_LABELS, zoneOf, zoneRange } from "@/lib/engine/zones";
import { formatClock, formatDate, formatDistance, formatDuration, formatNumber, formatPace } from "@/lib/formatters";
import type { HeartRateZones } from "@/lib/source/types";
import { sideWork } from "@/lib/engine/side-work";
import type { GoalLever } from "@/lib/engine/goal-gap";

type GoalLeverKey = GoalLever["key"];

export const SESSION_PROMPT_VERSION = "session-v20";

export const sessionCoachSchema = z.object({
  verdict: z.string().min(10).max(260),
  bullets: z.array(z.string().min(10).max(320)).min(3).max(4),
  keep: z.string().min(10).max(260),
  shouldHave: z.string().min(10).max(280),
  nextTime: z.string().min(10).max(280),
  /** Depuis session-v13 : ce que la séance change pour l'objectif (absent des analyses plus anciennes). */
  goalLink: z.string().max(280).optional(),
  /** Depuis session-v16 : pistes de travail à côté de la séance (renforcement, gammes…), reprises de « pistes_a_cote ». */
  sideWork: z.string().max(520).optional(),
  detail: z.string().min(20).max(1800),
});

export type SessionCoachOutput = z.infer<typeof sessionCoachSchema>;

/** Analyses antérieures à session-v7 (« Bien fait » / « À travailler ») : relues sans planter l'affichage. */
const legacySessionSchema = z.object({ verdict: z.string(), bullets: z.array(z.string()), wentWell: z.string(), toWork: z.string(), detail: z.string() });

export function normalizeSessionOutput(value: unknown): SessionCoachOutput | null {
  const current = sessionCoachSchema.safeParse(value);
  if (current.success) return current.data;
  const legacy = legacySessionSchema.safeParse(value);
  if (!legacy.success) return null;
  return { verdict: legacy.data.verdict, bullets: legacy.data.bullets, keep: legacy.data.wentWell, shouldHave: legacy.data.toWork, nextTime: "", detail: legacy.data.detail };
}

export const sessionCoachJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "bullets", "keep", "shouldHave", "nextTime", "goalLink", "sideWork", "detail"],
  properties: {
    verdict: { type: "string", description: "Une phrase de verdict, 180 caractères max." },
    bullets: { type: "array", minItems: 3, maxItems: 4, items: { type: "string" }, description: "3 constats chiffrés (4 au plus si vraiment utile), 200 caractères au plus chacun ; une cause seulement si \"causes_possibles\" en donne une." },
    keep: { type: "string", description: "Une chose réussie dans cette séance, avec son chiffre, dite avec tes mots. Une phrase, 160 caractères au plus." },
    shouldHave: { type: "string", description: "Comment elle aurait dû être menée : la consigne la plus utile de consignes_moteur.aurait_du, cible chiffrée en tête. Une ou deux phrases, 200 caractères au plus." },
    nextTime: { type: "string", description: "La prochaine séance de ce type : consignes_moteur.prochaine_fois, avec le format et la cible chiffrée. Une ou deux phrases, 200 caractères au plus." },
    goalLink: { type: "string", description: "Ce que cette séance change pour l'objectif : une phrase, 200 caractères au plus, qui reprend \"ecart_objectif\". Chaîne vide s'il n'y a pas d'objectif chiffré." },
    sideWork: { type: "string", description: "À travailler à côté : les une ou deux pistes les plus utiles de pistes_a_cote, avec leur dosage tel quel et le constat qui les justifie. 400 caractères au plus. Chaîne vide sans pistes_a_cote." },
    detail: { type: "string", description: "Deux ou trois phrases, 450 caractères au plus, avec seulement ce qui n'est ni dans le verdict ni dans les puces." },
  },
} as const;

export const SESSION_SYSTEM_PROMPT = `Tu es le coach de course de Bastien, coureur expérimenté (1 à 2 sorties/semaine). Tu analyses UNE séance à partir de son résumé chiffré.

Ta façon de coacher :
- Parle comme un entraîneur qui le connaît bien : franc, précis, concret, en tutoyant. Quand quelque chose ne va pas (allure, gestion de l'effort, régularité, cadence ou foulée), dis-le clairement, avec le chiffre qui le montre, et dis quoi faire. Quand c'est bon, dis-le simplement, sans en rajouter.
- Va à l'essentiel : ce qui compte le plus dans CETTE séance passe en premier ; un détail sans conséquence peut être laissé de côté.
- Écris avec tes mots. Les phrases du résumé sont des faits et des consignes à transmettre, pas un texte à recopier : reformule-les, garde leurs chiffres.
- Une consigne qui n'a pas changé depuis la dernière analyse (même cible dans DEJA_DIT) se dit en une phrase courte (« même consigne que la dernière fois : … ») en ajoutant ce qui a bougé ou non (« cadence 148 puis 151 pas/min ») ; ne recopie pas tout le paragraphe.
- Varie d'une analyse à l'autre. Le bloc DEJA_DIT (s'il suit le résumé) montre ce que tu as écrit récemment : n'en recycle ni les tournures ni les accroches. Un point qui reste vrai (une cadence basse, un levier de l'objectif) peut revenir, mais dit autrement et brièvement, en disant ce qui a bougé ou non depuis ; s'il n'apporte rien de neuf, passe à autre chose. Évite les formules toutes faites (« à reproduire », « continue comme ça », « la fin aussi facile que le début », « écoute tes sensations ») et n'ouvre pas chaque verdict par « dans tes repères ».

Ce qui ne se négocie pas :
- Chaque chiffre écrit figure tel quel dans le résumé : aucun calcul (pas même une différence entre deux valeurs), aucun chiffre nouveau. Un ratio ou un écart cité est repris avec la valeur à laquelle il se rapporte (« 326, soit 1,4 fois ta moyenne »). Une zone citée est celle indiquée entre parenthèses après la FC ; inutile de la répéter à chaque FC.
- Aucune interprétation médicale : ni douleur, ni blessure, ni fatigue ou forme de la personne. Ne nomme jamais une blessure ni une partie du corps tirées de ses notes : parle de sa reprise ou de sa coupure. Pas de « inquiétant » ni de « normal ». Les signaux du matin (VFC, FC de repos, sommeil) et le ressenti sont des faits : pas de « malgré » ni de lien de cause avec la séance. L'équilibre gauche/droite est un fait de foulée à suivre, jamais un signe de blessure. Pas de remarque sur la température.
- Parle à un coureur, pas à un système : ni « moteur », « charge utile », « données fournies », « format reconnu », « constats sûrs », « cible inventée », ni « comparables » (ni nom ni adjectif : dis « tes séances du même type »), ni « levier » (dis ce qu'il faut travailler : la fréquence, le volume, la sortie longue, l'allure).

Comment lire le résumé :
- Verdict : ton jugement de coach en une phrase, fidèle à "verdict_calcule.niveau" sans en recopier l'étiquette, appuyé sur l'écart principal de "comparaison.ecart_face_aux_comparables". Le nombre et l'ancienneté des séances de référence seulement si "comparaison_fragile" est vrai (dis alors que la comparaison est fragile). Si "format_reconnu" commence par « non », dis en mots simples que la séance ne ressemble pas à ce que son titre annonce et tiens-t'en à la durée, l'allure, la FC et les zones, sans évoquer de cible.
- Pas de redite : le verdict donne l'écart principal une fois ; chaque puce apporte un fait nouveau ; un même indicateur n'est pas à la fois dans "keep" et dans "shouldHave".
- Causes : une explication vient de "causes_possibles" (une hausse de charge corroborée passe en premier). Si la liste dit « aucune », décris ce qui s'est passé sans l'expliquer ni annoncer de tendance : pas de « parce que », « à cause de », « ça vient de ». Une séance meilleure que d'habitude n'a pas besoin de cause.
- Une valeur n'est « dans », « sous » ou « au-dessus de » une fourchette qu'après l'avoir comparée aux deux bornes ; près d'une borne, dis-le (« au bas de la plage ») plutôt que « pile dans la cible ».
- Allure plus rapide mais écart « à FC égale » défavorable (ou l'inverse) : dis en quelques mots que la FC était plus haute (ou plus basse), sinon les deux phrases semblent se contredire.
- Chaque puce doit dire quelque chose : pas de puce qui aligne cadence, distance ou dénivelé sans lecture. Un même chiffre ne revient pas d'un champ à l'autre, sauf la cible reprise dans une consigne.
- Foulée (cadence, contact au sol, oscillation, ratio vertical, équilibre gauche/droite, puissance) : si "foulee_face_aux_reperes" existe, la foulée sort nettement des repères courants : dis-le sans détour et donne la cible progressive indiquée, c'est souvent le point le plus utile de la séance. Si "dynamique_de_course.lecture" signale un progrès ou un recul, dis-le en une phrase. "tendance_foulee_semaines_precedentes" compare tes semaines passées, pas cette séance : présente-la comme telle (« ces dernières semaines »), jamais comme un chiffre de cette sortie. Un indicateur absent du résumé de la séance n'existe pas pour elle : ne le cite pas. Si rien ne ressort, n'en parle pas. Un pas plus court à cadence égale, c'est l'allure plus lente, pas une cause.
- Footing : la FC décide. FC dans la plage visée, une allure hors de la fourchette n'est pas un reproche (elle n'est qu'un repère) : ne demande pas de ralentir ni d'accélérer.
- Un écart dit « non concluant » (capteur, parcours) : n'en tire ni consigne ni reproche d'intensité fondé sur cette FC.
- Répétitions de moins de 60 s : pas de commentaire sur une répétition isolée (GPS imprécis), seulement la moyenne, la FC et la tenue.
- Footing ou récupération resté en zone facile : c'est ce qu'on attendait, dis-le. Un écart d'allure à FC égale sur un seul footing se lit sur plusieurs semaines : ne le présente pas comme un recul.
- Si "course" existe, c'est une course : juge le chrono face à ses courses précédentes et la gestion de l'allure (moitiés, blocs), sans consigne d'entraînement ni reproche d'intensité. "shouldHave" et "nextTime" tirent la leçon de gestion de course des moitiés, sans cible chiffrée nouvelle ; rien à en tirer : dis-le en quelques mots.

Ce que tu prescris :
- "shouldHave" et "nextTime" sont des consignes : verbe d'action, cible chiffrée en tête (allure, FC, récupération, placement), tirées de "consignes_moteur" (la première de "aurait_du" d'abord, au plus une secondaire courte). Si "aurait_du" dit qu'il n'y a rien à corriger, dis-le en quelques mots, sans affirmer que l'allure ou la FC était dans la cible si les chiffres la placent dehors ; mais si ton verdict ou une puce signale un écart défavorable, "shouldHave" ne dit jamais « rien à corriger » : donne la réponse à cet écart ("prochaine_fois", "pistes_a_cote") ou dis qu'il est à suivre à la prochaine séance du même type ; si "consignes_moteur" ne donne pas de cible pour ce format, dis-le plutôt que d'en inventer une.
- Un problème que tu signales trouve sa réponse dans "shouldHave", "nextTime" ou "sideWork" quand le résumé en donne une. Tu peux y ajouter une indication technique sans chiffre qui découle directement d'un constat de la séance (par exemple « pose le pied sous le bassin » pour une cadence basse) ; jamais de nouvelle cible chiffrée.
- "sideWork" : reprends la ou les deux pistes de "pistes_a_cote" les plus utiles, avec leur dosage, en disant quel constat les déclenche. Si une piste vient d'être donnée (DEJA_DIT), choisis-en une autre ou laisse vide, sauf si c'est le point principal et qu'il n'a pas bougé : dis-le alors en une phrase courte. Sans "pistes_a_cote", chaîne vide.
- "goalLink" : une phrase sur ce que CETTE séance change pour l'objectif, seulement si elle y change quelque chose : elle travaille le point principal de "ecart_objectif", ou elle montre un progrès ou un recul sur ce point. Une séance qui ne le travaille pas n'est pas un reproche (un footing n'a pas à travailler la vitesse) : dis ce qu'elle apporte (régularité, volume) ou laisse vide. L'action chiffrée de "ecart_objectif" n'est donnée que si DEJA_DIT ne la contient pas déjà. Sans "ecart_objectif" mais avec un objectif écrit, une phrase sur ce que cette séance apporte à cet objectif, seulement si c'est nouveau par rapport à DEJA_DIT. Chaîne vide plutôt qu'une phrase déjà dite. Ne juge pas si l'objectif est atteignable.

Format : "verdict" (une phrase), "bullets" (3 constats chiffrés ; un 4e seulement s'il change la lecture), "keep", "shouldHave", "nextTime", "goalLink" (une ou deux phrases courtes), "sideWork", "detail" (deux ou trois phrases nouvelles, jamais une redite des puces ni de "sideWork" ; charge, VFC ou sommeil seulement s'ils sortent de l'habitude ou expliquent la séance : n'écris jamais qu'ils sont normaux, ni que le ressenti n'est pas renseigné ; un indicateur sans lecture n'est pas cité, pas de « sans lecture particulière »).`;

type Session = {
  name: string;
  localDate: string;
  sport: string;
  distanceM: number | null;
  movingTimeS: number | null;
  averageSpeedMps: number | null;
  averageHeartRateBpm: number | null;
  elevationGainM: number | null;
  averageCadenceSpm: number | null;
};

type Comparable = { localDate: string; title: string; ageDays: number; nature?: "format" | "family"; older?: boolean; movingTimeS: number | null; distanceM: number | null; mainSpeedMps: number | null; mainHeartRateBpm: number | null; workSpeedMps: number | null; workHeartRateBpm: number | null };

export type SessionContextInput = {
  loadRatio: number | null;
  /** Charge des 7 jours AVANT la séance (sans elle) : ce qui peut expliquer la séance. */
  loadRatioBefore?: number | null;
  /** Hausse de charge corroborée (récupération, ressenti, charge absolue) ou simple repère. */
  loadAlertBefore?: { ratioHigh: boolean; actionable: boolean; reasons: string[] };
  acute7dBefore?: number;
  /** Charge 7 jours avant la séance, sa référence et leur rapport, calculés ensemble. */
  loadBefore?: { value: number; reference: number; ratio: number | null };
  acute7d: number;
  chronicWeekly28d: number;
  qualityBefore14d: Array<{ localDate: string; title: string; daysBefore: number }>;
  daysSincePreviousRun: number | null;
  /** Écart habituel minimal entre deux séances de qualité (jours) ; 3 par défaut. */
  rhythm?: { qualitySpacingDays: number };
  recovery: {
    hrv: SessionHrv;
    restingHr: { latest: number | null; delta: number | null };
    sleep: { latest: number | null; delta: number | null };
    flags: string[];
  };
};

function dynamicsLine(values: DynamicsValues): string {
  const parts: string[] = [];
  if (values.cadenceSpm != null) parts.push(`cadence ${values.cadenceSpm} pas/min`);
  if (values.groundContactMs != null) parts.push(`contact au sol ${values.groundContactMs} ms`);
  if (values.verticalOscillationMm != null) parts.push(`oscillation ${formatNumber(values.verticalOscillationMm / 10, 1)} cm`);
  if (values.verticalRatioPct != null) parts.push(`ratio vertical ${formatNumber(values.verticalRatioPct, 1)} %`);
  if (values.stepLengthM != null) parts.push(`pas de ${formatNumber(values.stepLengthM, 2)} m`);
  return parts.join(", ") || "—";
}

/** Lectures de foulée qui apprennent quelque chose : pas « foulée stable », ni le pas plus court qui n'est que l'allure. */
export function notableDynamics(metrics: ActivityMetrics, deltas: ComparisonDeltas): string[] {
  return readDynamics(metrics, deltas).filter((line) => !line.startsWith("Foulée stable") && !line.startsWith("Légère évolution") && !line.includes("à cadence égale"));
}

function describeDynamics(metrics: ActivityMetrics, deltas: ComparisonDeltas) {
  const dynamics = metrics.dynamics;
  if (!dynamics) return null;
  const notable = notableDynamics(metrics, deltas);
  // Rien qui ressorte : aucune clé (une consigne glissée dans une valeur pousse au contraire le coach à en parler).
  if (!notable.length) return null;
  return {
    base: dynamics.basis === "reps" ? "répétitions" : "séance courue hors échauffement",
    moyennes: dynamicsLine(dynamics),
    [dynamics.basis === "reps" ? "premiere_repetition" : "premiere_moitie"]: dynamicsLine(dynamics.early),
    [dynamics.basis === "reps" ? "derniere_repetition" : "deuxieme_moitie"]: dynamicsLine(dynamics.late),
    lecture: notable,
    comparables: deltas.dynamicsReference ? `${dynamicsLine(deltas.dynamicsReference.values)} (${deltas.dynamicsReference.count} séance${deltas.dynamicsReference.count > 1 ? "s" : ""})` : "—",
  };
}

/** « 261, soit 1,5 fois ta moyenne hebdo des 4 semaines précédentes (174) » : valeur, ratio et référence ensemble. */
export function loadLine(figure: { value: number; reference: number; ratio: number | null }): string {
  return figure.ratio == null ? `${figure.value} (pas encore de moyenne de référence)` : `${figure.value}, soit ${formatNumber(figure.ratio, 1)} fois ta moyenne hebdo des 4 semaines précédentes (${figure.reference})`;
}

function pct(value: number | null | undefined, digits = 1): string {
  return value == null ? "—" : `${formatNumber(value, digits)} %`;
}

function ageText(days: number): string {
  if (days < 14) return `il y a ${days} jours`;
  if (days < 60) return `il y a ${Math.round(days / 7)} semaines`;
  return `il y a ${Math.round(days / 30)} mois`;
}

const FLAG_TEXT: Record<string, string> = { hrv_low: "VFC sous la plage habituelle", resting_hr_high: "FC de repos au-dessus de la base", sleep_short: "nuit courte" };

/** « VFC basse » déclenchée par le seul statut 7 jours : la nuit est dans la plage, le texte doit le dire. */
type SessionHrv = { latest: number | null; baselineLow: number | null; baselineHigh: number | null; weeklyAvg?: number | null; lowBasis?: "night" | "week" | null };

function flagText(flag: string, recovery: { hrv: SessionHrv }): string {
  if (flag === "hrv_low" && recovery.hrv.lowBasis === "week") return "VFC moyenne sur 7 jours sous la plage habituelle (la nuit elle-même est dans la plage)";
  return FLAG_TEXT[flag] ?? flag;
}

function hrvLine(hrv: SessionHrv): string {
  if (hrv.latest == null) return "—";
  const range = `plage habituelle ${hrv.baselineLow ?? "—"}–${hrv.baselineHigh ?? "—"} ms`;
  if (hrv.lowBasis === "week" && hrv.weeklyAvg != null) return `${Math.round(hrv.latest)} ms cette nuit, dans la ${range} ; moyenne 7 jours ${Math.round(hrv.weeklyAvg)} ms, sous la plage`;
  return `${Math.round(hrv.latest)} ms (${range})`;
}

/** Causes que le moteur autorise : facteurs du contexte qui peuvent expliquer un écart (sinon, aucune). */
export function possibleCauses(context: SessionContextInput | null, feeling: { perceivedEffort: number | null; note: string } | null | undefined): string[] {
  const causes: string[] = [];
  if (context?.loadAlertBefore?.actionable) causes.push(`hausse de charge corroborée (${context.loadAlertBefore.reasons.join(", ")})`);
  const spacing = context?.rhythm?.qualitySpacingDays ?? 3;
  for (const entry of context?.qualityBefore14d ?? []) if (entry.daysBefore < spacing) causes.push(`${entry.title}, ${entry.daysBefore} jour${entry.daysBefore > 1 ? "s" : ""} avant`);
  for (const flag of context?.recovery.flags ?? []) causes.push(context ? flagText(flag, context.recovery) : (FLAG_TEXT[flag] ?? flag));
  if (feeling?.perceivedEffort != null && feeling.perceivedEffort >= 8) causes.push(`effort perçu ${feeling.perceivedEffort}/10`);
  if (feeling?.note) causes.push("ressenti noté par l'athlète");
  return causes;
}

export function buildSessionPayload(input: {
  session: Session;
  metrics: ActivityMetrics;
  deltas: ComparisonDeltas;
  verdict: SessionVerdict;
  comparables: Comparable[];
  zones: HeartRateZones;
  lactateThresholdSpeedMps: number | null;
  /** D'où vient le seuil retenu (« seuil observé 4:10/km (…), la montre l'estime à 4:21/km »). */
  thresholdBasis?: string | null;
  context: SessionContextInput | null;
  goal: Record<string, string>;
  /** Levier principal et action pour chaque objectif chiffré (moteur). */
  goalGaps?: string[];
  feeling?: { perceivedEffort: number | null; note: string } | null;
  prescription?: Prescription | null;
  /** Levier principal de l'objectif (pistes « volume »). */
  goalLever?: GoalLeverKey | null;
  /** Tendance de la foulée sur les sorties faciles (lignes qui ressortent seulement). */
  dynamicsTrend?: string[];
  /** Effort de course reconnu : jugé sur le chrono face aux courses, sans consigne d'entraînement. */
  race?: { name: string; timeS: number } | null;
}) {
  const { session, metrics, deltas, verdict, zones, context } = input;
  const pistes = sideWork({ metrics, goalLever: input.goalLever ?? null, reference: comparableReference(deltas) }).map((item) => item.text);
  // Chaque FC porte sa zone : Claude ne peut plus se tromper de zone.
  const bpm = (value: number | null | undefined): string => {
    if (value == null) return "—";
    // Zone de la valeur AFFICHÉE (arrondie) : 166,6 bpm s'écrit 167 bpm, donc Z5 si le plancher de Z5 est 167.
    const rounded = Math.round(value);
    const zone = zoneOf(rounded, zones);
    return `${rounded} bpm (${zone === 0 ? "sous Z1" : `Z${zone}`})`;
  };
  const work = metrics.work;
  // Répétitions courtes : l'allure de chacune est du bruit GPS, on ne la transmet pas.
  const shortReps = work != null && work.averageDurationS < SHORT_REP_S;
  const gain = deltas.paceAtEqualHrGainSPerKm;
  const hrDelta = deltas.hrAtEqualPaceDeltaBpm;
  const workGain = deltas.work?.paceAtEqualHrGainSPerKm ?? null;
  const prescription = input.prescription ?? null;
  return {
    format_reconnu: input.race ? "course" : prescription?.status === "none" ? `non : ${prescription.reason}` : "oui",
    ...(input.race
      ? { course: { distance: input.race.name, chrono: formatClock(input.race.timeS), lecture: "effort de course : le chrono face à ses courses précédentes et la gestion de l'allure ; aucun reproche d'intensité, aucune consigne d'entraînement, aucune comparaison avec des footings" } }
      : {}),
    seance: {
      date: formatDate(session.localDate, "long"),
      type: input.race ? `Course · ${input.race.name}` : sessionTitle(metrics),
      intensite: work ? (INTERVAL_INTENSITY_LABELS[metrics.kind] ?? "—") : SESSION_KIND_LABELS[metrics.kind],
      terrain: session.sport === "trail_running" ? "trail" : session.sport === "treadmill_running" ? "tapis" : "route",
      distance: formatDistance(session.distanceM, 2),
      duree: formatClock(session.movingTimeS),
      allure_moyenne: formatPace(session.averageSpeedMps),
      fc_moyenne: bpm(session.averageHeartRateBpm),
      allure_hors_echauffement: formatPace(metrics.mainSpeedMps),
      fc_hors_echauffement: bpm(metrics.mainHeartRateBpm),
      denivele_positif: session.elevationGainM != null ? `${Math.round(session.elevationGainM)} m` : "—",
      cadence: session.averageCadenceSpm ? `${Math.round(session.averageCadenceSpm)} pas/min` : "—",
    },
    structure: work
      ? {
          repetitions: `${work.reps} répétitions de ${work.averageDurationS < 600 ? formatClock(work.averageDurationS) : formatDuration(work.averageDurationS)}${work.averageDistanceM ? ` (${formatDistance(work.averageDistanceM, 2)})` : ""}`,
          allure_repetitions: formatPace(work.averageSpeedMps),
          fc_moyenne_repetitions: bpm(work.averageHeartRateBpm),
          fc_max_moyenne_repetitions: bpm(work.peakHeartRateBpm),
          ...(shortReps
            ? { precision: `répétitions de moins de ${SHORT_REP_S} s : l'allure de chacune est imprécise au GPS, seules la moyenne, la FC et la tenue en fin de série comptent` }
            : { ecart_entre_rep_la_plus_rapide_et_la_plus_lente: work.paceSpreadSPerKm == null ? "—" : `${work.paceSpreadSPerKm} s/km` }),
          evolution_premieres_vs_dernieres: work.fadeSPerKm == null ? "—" : work.fadeSPerKm === 0 ? "même allure" : `dernières ${Math.abs(work.fadeSPerKm)} s/km plus ${work.fadeSPerKm > 0 ? "lentes" : "rapides"}`,
          // Chrono (1:30) et non « 1 min » : formatDuration tronque les secondes.
          recuperation_moyenne: work.averageRecoveryS ? formatClock(work.averageRecoveryS) : "—",
          detail_repetitions: shortReps ? "—" : work.repsDetail.slice(0, 8).map((rep, index) => `#${index + 1} ${formatClock(rep.durationS)}${rep.distanceM ? ` ${formatDistance(rep.distanceM, 2)}` : ""} à ${formatPace(rep.speedMps)}, FC ${bpm(rep.heartRateBpm)}, max ${bpm(rep.maxHeartRateBpm)}${rep.recoveryAfterS ? `, récup ${formatClock(rep.recoveryAfterS)}` : ""}`),
        }
      : metrics.halves
        ? {
            premiere_moitie: `${formatPace(metrics.halves.first.speedMps)} à ${bpm(metrics.halves.first.heartRateBpm)}`,
            deuxieme_moitie: `${formatPace(metrics.halves.second.speedMps)} à ${bpm(metrics.halves.second.heartRateBpm)}`,
            deuxieme_moitie_vs_premiere: metrics.halves.fadeSPerKm === 0 ? "même allure" : `${Math.abs(metrics.halves.fadeSPerKm)} s/km plus ${metrics.halves.fadeSPerKm > 0 ? "lente" : "rapide"}`,
            // Découplage allure/FC (allure par battement perdue d'une moitié à l'autre), pas une hausse de la FC.
            derive_cardiaque: metrics.halves.driftPct == null ? "—" : `${pct(metrics.halves.driftPct)} d'allure par battement perdue en 2e moitié (pas une variation de la FC)`,
            ...(metrics.blocks ? { blocs_5_km: metrics.blocks.map((block) => `${formatNumber(block.fromKm, 1)}–${formatNumber(block.toKm, 1)} km : ${formatPace(block.speedMps)}, ${bpm(block.heartRateBpm)}`) } : {}),
          }
        : { note: "Séance trop courte pour comparer deux moitiés." },
    ...(describeDynamics(metrics, deltas) ? { dynamique_de_course: describeDynamics(metrics, deltas) } : {}),
    // Seulement quand une valeur sort nettement des repères courants (sorties faciles et longues) : le coach peut le dire franchement.
    ...(strideReferenceLines(metrics).length ? { foulee_face_aux_reperes: strideReferenceLines(metrics) } : {}),
    // Seulement sur une sortie facile ou longue, et seulement quand un progrès ou un recul ressort (sinon aucune clé : rien à dire).
    ...(input.dynamicsTrend?.length && (metrics.family === "easy" || metrics.family === "long") ? { tendance_foulee_semaines_precedentes: input.dynamicsTrend } : {}),
    temps_en_zones: metrics.zoneShares ? Object.fromEntries(metrics.zoneShares.map((share, index) => [ZONE_LABELS[(index + 1) as 1 | 2 | 3 | 4 | 5], `${Math.round(share * 100)} %`])) : null,
    comparaison: {
      nombre_seances_comparables: deltas.count,
      ecart_face_aux_comparables: verdict.signals.find((signal) => signal.primary)?.label ?? "—",
      comparaison_fragile: verdict.fewComparables,
      // Texte d'origine quand toutes les séances sont du même format et de moins d'un an (charge utile inchangée).
      criteres: input.comparables.some((run) => run.nature === "family" || run.older)
        ? "d'abord même format de répétitions, durée et dénivelé proches, moins d'un an ; faute de 3 séances, même famille (fractionné court ou long, format différent : seules l'allure moyenne des répétitions et la FC se comparent, pas la régularité) et jusqu'à 2 ans"
        : "même famille de séance, même format de répétitions, durée et dénivelé proches, moins d'un an",
      seances: input.comparables.map((run) => ({
        ...(run.nature === "family" ? { nature: "même famille, format différent" } : {}),
        ...(run.older ? { ancienne: "plus d'un an : repère moins fiable" } : {}),
        date: formatDate(run.localDate, "medium"),
        anciennete: ageText(run.ageDays),
        type: run.title,
        duree: formatClock(run.movingTimeS),
        distance: formatDistance(run.distanceM, 2),
        ...(work ? { allure_repetitions: formatPace(run.workSpeedMps), fc_repetitions: bpm(run.workHeartRateBpm) } : { allure: formatPace(run.mainSpeedMps), fc: bpm(run.mainHeartRateBpm) }),
      })),
      ...(work
        ? {
            repetitions_comparables: deltas.work?.reference ? { allure: formatPace(deltas.work.reference.speedMps), fc: bpm(deltas.work.reference.heartRateBpm), ...(shortReps ? {} : { ecart_entre_rep_la_plus_rapide_et_la_plus_lente: deltas.work.reference.paceSpreadSPerKm == null ? "—" : `${deltas.work.reference.paceSpreadSPerKm} s/km` }) } : null,
            repetitions_ecart_brut: deltas.work?.reference?.speedMps && work ? (() => { const raw = paceSeconds(work.averageSpeedMps) - paceSeconds(deltas.work.reference.speedMps); return raw === 0 ? "même allure" : `${Math.abs(raw)} s/km plus ${raw > 0 ? "lentes" : "rapides"}`; })() : "—",
            repetitions_allure_a_fc_egale: workGain == null ? "—" : Math.abs(workGain) < 2 ? "identique" : `${formatNumber(Math.abs(workGain))} s/km plus ${workGain > 0 ? "rapide" : "lent"}`,
          }
        : {
            allure_moyenne_comparables: formatPace(deltas.reference.speedMps),
            fc_moyenne_comparables: bpm(deltas.reference.heartRateBpm),
            allure_a_fc_egale: gain == null ? "—" : Math.abs(gain) < 2 ? "identique" : `${formatNumber(Math.abs(gain))} s/km plus ${gain > 0 ? "rapide" : "lent"}`,
            fc_a_allure_egale: hrDelta == null ? "—" : hrDelta === 0 ? "identique" : `${formatNumber(Math.abs(hrDelta))} bpm plus ${hrDelta > 0 ? "haute" : "basse"}`,
            derive_cardiaque_comparables: pct(deltas.drift.reference),
            deuxieme_moitie_comparables: deltas.fadeSPerKm.reference == null ? "—" : `${Math.abs(deltas.fadeSPerKm.reference)} s/km plus ${deltas.fadeSPerKm.reference > 0 ? "lente" : "rapide"}`,
          }),
    },
    contexte_de_la_seance: context
      ? {
          charge_garmin_7_jours_avant_la_seance: context.loadBefore ? loadLine(context.loadBefore) : "—",
          hausse_de_charge: !context.loadAlertBefore?.ratioHigh ? "non" : context.loadAlertBefore.actionable ? `corroborée : ${context.loadAlertBefore.reasons.join(", ")}` : "ratio élevé mais non corroboré (ni signal de récupération, ni ressenti élevé, ni charge inhabituelle) : simple repère",
          jours_depuis_course_precedente: context.daysSincePreviousRun == null ? "—" : String(context.daysSincePreviousRun),
          seances_de_qualite_14_jours_avant: context.qualityBefore14d.length ? context.qualityBefore14d.map((entry) => `${entry.title}, ${entry.daysBefore} jours avant`) : "aucune",
          recuperation_du_jour: {
            vfc: hrvLine(context.recovery.hrv),
            fc_repos: context.recovery.restingHr.latest != null ? `${Math.round(context.recovery.restingHr.latest)} bpm au repos (${context.recovery.restingHr.delta == null ? "base inconnue" : `${context.recovery.restingHr.delta >= 0 ? "+" : "−"}${Math.abs(context.recovery.restingHr.delta)} vs base`})` : "—",
            sommeil: context.recovery.sleep.latest != null ? formatDuration(context.recovery.sleep.latest) : "—",
            signaux_degrades: context.recovery.flags.length ? context.recovery.flags.map((flag) => flagText(flag, context.recovery)) : "aucun",
          },
        }
      : null,
    causes_possibles: (() => { const causes = possibleCauses(context, input.feeling); return causes.length ? causes : "aucune"; })(),
    objectif: input.goal,
    ...(input.goalGaps?.length ? { ecart_objectif: input.goalGaps } : {}),
    ressenti: input.feeling ? { effort_percu: input.feeling.perceivedEffort != null ? `${input.feeling.perceivedEffort}/10` : "—", note: input.feeling.note || "—" } : "non renseigné",
    verdict_calcule: {
      niveau: VERDICT_LABELS[verdict.level],
      signaux: verdict.signals.map((signal) => `${signal.primary ? "PRINCIPAL " : ""}${signal.tone === "good" ? "positif" : signal.tone === "watch" ? "à surveiller" : "neutre"} : ${signal.label}`),
    },
    consignes_moteur: describePrescription(input.prescription ?? null),
    ...(pistes.length ? { pistes_a_cote: pistes } : {}),
    reperes_athlete: {
      zones_fc: Object.fromEntries(([1, 2, 3, 4, 5] as const).map((zone) => [ZONE_LABELS[zone], `${zoneRange(zone, zones)[0]}–${zoneRange(zone, zones)[1]} bpm`])),
      seuil: input.lactateThresholdSpeedMps && zones.lactateThresholdHeartRateBpm ? `${formatPace(input.lactateThresholdSpeedMps)} à ${thresholdAtZ4Z5Boundary(zones) ? `${zones.lactateThresholdHeartRateBpm} bpm (limite Z4–Z5)` : bpm(zones.lactateThresholdHeartRateBpm)}${input.thresholdBasis ? ` (${input.thresholdBasis})` : ""}` : "—",
    },
  };
}

export type SessionPayload = ReturnType<typeof buildSessionPayload>;

/** Cible lisible : « allure 5 km réaliste : 4:03–4:09/km, 167–180 bpm (Z5) ». La plage de zones suit la FC. */
export function targetText(target: PrescriptionTarget): string {
  const pace = target.paceFastS != null && target.paceSlowS != null ? `${formatPace(1000 / target.paceFastS).replace("/km", "")}–${formatPace(1000 / target.paceSlowS)}, ` : "";
  return `${target.label} : ${pace}${target.heartRateLow}–${target.heartRateHigh} bpm (${target.zone})`;
}

function describePrescription(prescription: Prescription | null) {
  if (!prescription) return null;
  if (prescription.status === "none") return { note: `pas de consigne chiffrée (${prescription.reason})` };
  return {
    cible_du_format: targetText(prescription.target),
    aurait_du: prescription.shouldHave.length ? prescription.shouldHave : ["rien à corriger sur l'exécution"],
    a_reproduire: prescription.keep ?? "—",
    prochaine_fois: prescription.next.cue,
    ...(prescription.goal ? { repere_du_moment: paceReferenceSentence(prescription.goal) } : {}),
  };
}

/**
 * `alreadySaid` : formulations de ses analyses récentes (hors empreinte du cache : une nouvelle analyse ailleurs
 * ne périme pas celle-ci), pour que le coach ne répète pas la même phrase d'une séance à l'autre.
 */
export function buildSessionPrompt(payload: SessionPayload, alreadySaid: string[] = []): string {
  return `Analyse cette séance.\n\n${JSON.stringify(payload)}${alreadySaidBlock(alreadySaid)}`;
}

export function alreadySaidBlock(lines: string[]): string {
  const kept = [...new Set(lines.map((line) => line.trim()).filter(Boolean))].slice(0, 10);
  return kept.length ? `\n\nDEJA_DIT (ce que tu as écrit récemment, pour varier ; ce ne sont pas des données de cette séance) :\n${kept.map((line) => `- ${line}`).join("\n")}` : "";
}
