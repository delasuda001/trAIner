import "server-only";

import type { z } from "zod";
import { primaryGap } from "@/lib/engine/goal-gap";
import { currentCoachModel, getLlmClient } from "@/lib/coach";
import { createClaudeAgentClient } from "@/lib/coach/claude-agent-client";
import { LLM_FAILURE_MESSAGES, LlmError, type LlmClient, type LlmFailureKind } from "@/lib/coach/llm";
import { buildWeeklyPrompt, WEEKLY_MODEL, WEEKLY_PROMPT_VERSION, WEEKLY_SYSTEM_PROMPT, weeklyReviewJsonSchema, weeklyReviewSchema, type WeeklyReview } from "@/lib/coach/weekly-review";
import { buildWeeklyDossier } from "./weekly-dossier";
import { afterOutlook, afterSessionAnalysis } from "@/lib/server/quality-service";
import { allowedNumbers, collectText, excerpt, findAbsentDynamics, findUnsupportedCauses, findStateJudgements, findUnsupportedMultiples, findUnsupportedNumbers, findZoneContradictions } from "@/lib/coach/number-guard";
import { trendLinesFor } from "@/lib/engine/dynamics-trend";
import { zoneOf } from "@/lib/engine/zones";
import { goalForCoach } from "@/lib/goal/goal";
import { buildOutlookPayload, buildOutlookPrompt, OUTLOOK_PROMPT_VERSION, OUTLOOK_SYSTEM_PROMPT, outlookCoachJsonSchema, outlookCoachSchema, type OutlookCoachOutput } from "@/lib/coach/outlook-coach";
import { buildSessionPayload, buildSessionPrompt, alreadySaidBlock, normalizeSessionOutput, SESSION_PROMPT_VERSION, SESSION_SYSTEM_PROMPT, sessionCoachJsonSchema, sessionCoachSchema, type SessionCoachOutput } from "@/lib/coach/session-coach";
import { createCoachOutputRepository } from "@/lib/db/repositories/coach-output-repository";
import { requireActiveMember } from "@/lib/profiles/context";
import { systemPromptFor } from "@/lib/coach/athlete";
import { fingerprintMatch, hashPayload, storedFingerprint } from "@/lib/coach/fingerprint";
import { checkQuota } from "./quota";
import { TASK_ESTIMATE } from "@/lib/bench/budget";
import { recordFailure, recordUsage, refreshRateLimits } from "./usage";
import { analyzeSession, getDashboard, loadContext, type Dashboard, type SessionAnalysis } from "./analytics";

export type CoachResult<T> =
  /** `goalStale` : seul l'objectif a changé depuis ; ce que la sortie dit de l'objectif (goalLink) n'est plus à jour. */
  | { status: "ready"; output: T; model: string; createdAt: string; goalStale?: boolean }
  | { status: "missing"; previous?: { output: T; model: string; createdAt: string; promptVersion: string } }
  | { status: "error"; kind: LlmFailureKind; message: string; /** Quota : heure où l'analyse redevient possible (ISO). */ freesAt?: string | null };

type Job<T> = {
  kind: "session" | "outlook" | "weekly";
  /** Client LLM imposé (ex. Opus pour le bilan hebdomadaire) ; sinon le modèle choisi dans les paramètres. */
  client?: LlmClient;
  subject: string;
  promptVersion: string;
  payload: unknown;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  jsonSchema: Record<string, unknown>;
  /** Relit une sortie en cache (format éventuellement antérieur) ; null si illisible. */
  normalize?: (value: unknown) => T | null;
  /** Zone FC d'une valeur, pour rejeter une zone mal attribuée dans le texte. */
  zoneOf: (heartRate: number) => number;
  /**
   * Charge utile recalculée SANS objectif. Son empreinte est gardée à côté de l'empreinte
   * complète (« complète~sans-objectif ») : saisir ou changer l'objectif ne périme pas une
   * analyse passée. Les sorties enregistrées avant (une seule empreinte) se lisent comme avant.
   */
  goalFreePayload?: () => unknown;
  /** Contrôles propres au job (ex. indicateur de foulée que la séance ne mesure pas), ajoutés au garde-fou. */
  check?: (text: string) => string[];
  /** Dernière mise en forme d'une sortie acceptée (ex. lien à l'objectif vidé sans écart à l'objectif). */
  finalize?: (output: T) => T;
};

const inFlight = new Map<string, Promise<CoachResult<unknown>>>();
/**
 * Appels en cours par profil : la consommation n'est enregistrée qu'après la réponse, donc chaque appel en cours
 * réserve son estimation dans le contrôle des plafonds (sinon 30 demandes lancées ensemble passeraient toutes).
 */
const pendingCalls = new Map<string, number>();

function hashOf(job: Job<unknown>): string {
  return hashPayload(job.promptVersion, job.payload);
}

function storedHash(job: Job<unknown>): string {
  return storedFingerprint(job.promptVersion, job.payload, job.goalFreePayload?.() ?? null);
}

/** Le modèle d'une sortie enregistrée (« claude-opus-5-5 ») correspond-il au modèle choisi (« opus ») ? */
export function sameModel(stored: string, chosen: string): boolean {
  return stored.toLowerCase().includes(chosen.toLowerCase());
}

/**
 * Sortie en cache pour ce job. `model` : modèle voulu (celui du coach par défaut, ou une version demandée pour
 * comparer) ; une analyse faite avec un autre modèle s'affiche « à mettre à jour », avec de quoi la refaire. Les jobs à
 * modèle imposé (bilan hebdomadaire, `job.client`) ne regardent pas le modèle.
 */
function cached<T>(job: Job<T>, model: string | null = job.client ? null : currentCoachModel()): CoachResult<T> {
  const rows = createCoachOutputRepository().history(job.kind, job.subject);
  const latest = rows[0];
  if (!latest) return { status: "missing" };
  const read = (row: (typeof rows)[number]) => {
    const raw: unknown = JSON.parse(row.outputJson);
    return job.normalize ? job.normalize(raw) : (raw as T);
  };
  const mine = model ? rows.find((row) => sameModel(row.model, model)) : latest;
  const shown = mine ?? latest;
  const output = read(shown);
  if (output == null) return { status: "missing" };
  // Données modifiées depuis (ressenti, nouvelles séances…) ou autre modèle : on garde l'analyse sous la main pour l'afficher comme « à mettre à jour ».
  const match = mine ? fingerprintMatch(mine.inputHash, job.promptVersion, job.payload, job.goalFreePayload) : null;
  if (!match) return { status: "missing", previous: { output, model: shown.model, createdAt: shown.createdAt, promptVersion: shown.promptVersion } };
  return { status: "ready", output, model: shown.model, createdAt: shown.createdAt, ...(match === "goal-free" ? { goalStale: true } : {}) };
}

export type CoachVersion = { model: string; createdAt: string; current: boolean };

/** Dernière analyse d'un sujet par modèle, avec les consignes en place : de quoi comparer les modèles. */
export function coachVersions(kind: "session" | "outlook", subject: string): CoachVersion[] {
  const promptVersion = kind === "session" ? SESSION_PROMPT_VERSION : OUTLOOK_PROMPT_VERSION;
  const chosen = currentCoachModel();
  const seen = new Set<string>();
  const versions: CoachVersion[] = [];
  for (const row of createCoachOutputRepository().history(kind, subject)) {
    const family = ["opus", "sonnet", "haiku"].find((name) => sameModel(row.model, name)) ?? row.model;
    if (row.promptVersion !== promptVersion || seen.has(family)) continue;
    seen.add(family);
    versions.push({ model: family, createdAt: row.createdAt, current: family === chosen });
  }
  return versions;
}

/** `preparation` : appel lancé par Bastien pour préparer un invité (compté à part, hors plafonds personnels). */
/**
 * `operator` : relance décidée par Bastien en ligne de commande (`scripts/regenerate-analyses.ts`, après un changement
 * des consignes) : comptée comme une préparation, sans les plafonds des invités ni la garde de l'abonnement, que le
 * script surveille lui-même. Jamais accessible depuis l'interface.
 */
async function generate<T>(job: Job<T>, options: { preparation?: boolean; operator?: boolean } = {}): Promise<CoachResult<T>> {
  const hit = cached(job);
  if (hit.status === "ready") return hit;
  const inputHash = hashOf(job as Job<unknown>);
  const key = `${requireActiveMember().id}:${job.kind}:${job.subject}:${inputHash}`;
  const running = inFlight.get(key);
  if (running) return running as Promise<CoachResult<T>>;
  // Plafonds du test familial : vérifiés seulement quand un appel serait réellement fait.
  // Relevé de l'abonnement de moins de 2 min avant de décider (sans token, ≈ 1 s au plus).
  if (!options.operator) await refreshRateLimits({ maxAgeMs: 2 * 60_000, waitMs: 4_000 });
  const memberId = requireActiveMember().id;
  const reserved = pendingCalls.get(memberId) ?? 0;
  const quota = options.operator ? { allowed: true as const } : checkQuota(TASK_ESTIMATE.generation * (reserved + 1), options);
  const usageKind = options.preparation || options.operator ? "prepare" : job.kind;
  if (!quota.allowed) return { status: "error", kind: "quota", message: quota.message, freesAt: quota.freesAt };

  pendingCalls.set(memberId, reserved + 1);
  const task = (async (): Promise<CoachResult<T>> => {
    const allowed = allowedNumbers(job.payload);
    let prompt = job.prompt;
    try {
      // Deux essais au plus : le second signale à Claude les chiffres non sourcés du premier.
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        let response;
        try {
          response = await (job.client ?? getLlmClient()).generateStructured({ system: job.system, prompt, schema: job.schema, jsonSchema: job.jsonSchema });
        } catch (error) {
          recordFailure(usageKind, job.subject, (job.client ?? getLlmClient()).name, error);
          if (attempt === 1 && error instanceof LlmError && error.kind === "invalid_output") {
            console.warn(`[coach] ${job.kind} : format refusé (essai 1), nouvel essai`);
            prompt = `${job.prompt}\n\nATTENTION : ta réponse précédente ne respectait pas le format (longueurs maximales). Fais plus court.`;
            continue;
          }
          throw error;
        }
        const text = collectText(response.data);
        const unsupported = [...findUnsupportedNumbers(text, allowed), ...findZoneContradictions(text, job.zoneOf), ...findUnsupportedMultiples(text, job.payload), ...findUnsupportedCauses(text, job.payload), ...findStateJudgements(text), ...(job.check?.(text) ?? [])];
        recordUsage(usageKind, job.subject, response.model, unsupported.length ? "rejected" : "ok", response.usage);
        if (unsupported.length === 0) {
          const output = job.finalize ? job.finalize(response.data) : response.data;
          const row = createCoachOutputRepository().save({ kind: job.kind, subject: job.subject, inputHash: storedHash(job as Job<unknown>), model: response.model, promptVersion: job.promptVersion, output });
          return { status: "ready", output, model: response.model, createdAt: row.createdAt };
        }
        console.warn(`[coach] ${job.kind} : chiffres ou zones non sourcés (essai ${attempt}) : ${unsupported.map((token) => excerpt(text, token.split(" ")[0])).join(" | ")}`);
        prompt = `${job.prompt}\n\nATTENTION : ta réponse précédente contenait des erreurs (${unsupported.join(" ; ")}). Réécris-la en n'utilisant que des chiffres et des zones présents tels quels dans la charge utile, sans cause absente de "causes_possibles".`;
      }
      throw new LlmError("invalid_output", "Chiffres non sourcés");
    } catch (error) {
      const kind: LlmFailureKind = error instanceof LlmError ? error.kind : "unavailable";
      console.warn(`[coach] ${job.kind} en échec (${kind}) : ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`);
      return { status: "error", kind, message: LLM_FAILURE_MESSAGES[kind] };
    } finally {
      inFlight.delete(key);
      const left = (pendingCalls.get(memberId) ?? 1) - 1;
      if (left > 0) pendingCalls.set(memberId, left);
      else pendingCalls.delete(memberId);
    }
  })();
  inFlight.set(key, task as Promise<CoachResult<unknown>>);
  return task;
}

/** Charge utile d'une séance telle qu'envoyée au coach (sert aussi au relecteur indépendant). */
export function sessionPayload(analysis: SessionAnalysis) {
  return buildSessionPayload({
    session: analysis.activity,
    metrics: analysis.metrics,
    deltas: analysis.deltas,
    verdict: analysis.verdict,
    comparables: analysis.comparables,
    zones: analysis.profile.zones,
    lactateThresholdSpeedMps: analysis.profile.lactateThresholdSpeedMps,
    context: analysis.context,
    goal: goalForCoach(analysis.goal, analysis.activity.localDate),
    thresholdBasis: analysis.profile.threshold?.basis ?? null,
    // Sans action (rien à proposer) : pas de phrase « garde la régularité » à recopier à chaque analyse.
    goalGaps: analysis.goalGaps.filter((gap) => gap.action != null).map((gap) => gap.summary),
    feeling: analysis.feeling,
    prescription: analysis.prescription,
    goalLever: primaryGap(analysis.goalGaps)?.main ?? null,
    // Tendance des semaines précédentes, limitée aux indicateurs que cette séance mesure (jamais un chiffre de ceinture sur une séance sans).
    dynamicsTrend: trendLinesFor(analysis.dynamicsTrend, analysis.metrics),
    race: analysis.race,
  });
}

/**
 * Ce que le coach a écrit récemment (hors empreinte) : verdict, point à garder, lien à l'objectif et pistes des
 * 3 dernières analyses d'autres séances, ou des 3 derniers conseils du jour. Sert à varier d'une fois sur l'autre.
 */
function recentlySaid(kind: "session" | "outlook", exceptSubject: string): string[] {
  const rows = createCoachOutputRepository().recent(kind, 4).filter((row) => row.subject !== exceptSubject || kind === "outlook");
  const fields = kind === "session" ? ["verdict", "keep", "goalLink", "sideWork", "detail"] : ["executionTip", "suggestionWhy", "progressionSentence"];
  // Trois dernières sorties : un lien à l'objectif ou une phrase de progression ne revient plus un jour sur deux.
  return rows.slice(0, 3).flatMap((row) => {
    try {
      const output = JSON.parse(row.outputJson) as Record<string, unknown>;
      return fields.map((field) => output[field]).filter((value): value is string => typeof value === "string" && value.length > 0);
    } catch {
      return [];
    }
  });
}

/** La même séance analysée comme si aucun objectif n'était renseigné. */
function goalFreeSessionPayload(activityId: string): unknown {
  const context = loadContext();
  const analysis = analyzeSession(activityId, { ...context, goal: null });
  return analysis ? sessionPayload(analysis) : null;
}

function sessionJob(analysis: SessionAnalysis): Job<SessionCoachOutput> {
  const payload = sessionPayload(analysis);
  // Sans objectif renseigné, pas de lien à l'objectif.
  // Champ réduit à de la ponctuation (« "> », vu une fois au banc) : vidé plutôt qu'affiché.
  const debris = (value: string | undefined): string | undefined => (value != null && /^[\s"'<>{}[\]().,;:-]*$/.test(value) ? "" : value);
  const finalize = (output: SessionCoachOutput): SessionCoachOutput => ({ ...output, sideWork: debris(output.sideWork), detail: debris(output.detail) ?? output.detail, goalLink: analysis.goal ? debris(output.goalLink) : "" });
  const dynamics = analysis.metrics.dynamics;
  const check = (text: string) => findAbsentDynamics(text, { groundContactMs: dynamics?.groundContactMs != null, verticalRatioPct: dynamics?.verticalRatioPct != null, verticalOscillationMm: dynamics?.verticalOscillationMm != null, groundContactBalancePct: dynamics?.groundContactBalancePct != null, powerW: dynamics?.powerW != null });
  return { check, finalize, goalFreePayload: () => goalFreeSessionPayload(analysis.activity.id), normalize: normalizeSessionOutput, zoneOf: (hr: number) => zoneOf(hr, analysis.profile.zones), kind: "session", subject: analysis.activity.id, promptVersion: SESSION_PROMPT_VERSION, payload, system: systemPromptFor(SESSION_SYSTEM_PROMPT, { isAdmin: requireActiveMember().role === "admin", runsPerWeek12w: analysis.context.rhythm.runsPerWeek12w, level: analysis.context.level }), prompt: buildSessionPrompt(payload, recentlySaid("session", analysis.activity.id)), schema: sessionCoachSchema, jsonSchema: sessionCoachJsonSchema as unknown as Record<string, unknown> };
}

export function outlookPayload(dashboard: Dashboard) {
  return buildOutlookPayload({ suggestion: dashboard.suggestion, progression: dashboard.progression, recovery: dashboard.recovery, load: dashboard.load, goal: goalForCoach(dashboard.goal, dashboard.today), lastSameType: dashboard.lastSameType, goalGaps: dashboard.goalGaps.filter((gap) => gap.action != null).map((gap) => gap.summary) });
}

function outlookJob(dashboard: Dashboard): Job<OutlookCoachOutput> {
  const payload = buildOutlookPayload({ suggestion: dashboard.suggestion, progression: dashboard.progression, recovery: dashboard.recovery, load: dashboard.load, goal: goalForCoach(dashboard.goal, dashboard.today), lastSameType: dashboard.lastSameType, goalGaps: dashboard.goalGaps.filter((gap) => gap.action != null).map((gap) => gap.summary) });
  return { zoneOf: (hr: number) => zoneOf(hr, dashboard.profile.zones), kind: "outlook", subject: "current", promptVersion: OUTLOOK_PROMPT_VERSION, payload, system: systemPromptFor(OUTLOOK_SYSTEM_PROMPT, { isAdmin: requireActiveMember().role === "admin", runsPerWeek12w: dashboard.rhythm.runsPerWeek12w, level: dashboard.level.level }), prompt: `${buildOutlookPrompt(payload)}${alreadySaidBlock(recentlySaid("outlook", "current"))}`, schema: outlookCoachSchema, jsonSchema: outlookCoachJsonSchema as unknown as Record<string, unknown> };
}

/** Lecture seule : jamais d'appel à Claude au chargement d'une page. */
export function readSessionCoach(analysis: SessionAnalysis, model?: string | null): CoachResult<SessionCoachOutput> {
  return cached(sessionJob(analysis), model ?? currentCoachModel());
}

export function generateSessionCoach(analysis: SessionAnalysis): Promise<CoachResult<SessionCoachOutput>> {
  return generate(sessionJob(analysis)).then((result) => checkedSession(analysis, result));
}

/** Contrôle de cohérence après chaque analyse produite (règles en code ; constats vus par Bastien seul). */
function checkedSession(analysis: SessionAnalysis, result: CoachResult<SessionCoachOutput>): CoachResult<SessionCoachOutput> {
  if (result.status === "ready") afterSessionAnalysis(analysis, loadContext(), result.output);
  return result;
}

function checkedOutlook(dashboard: Dashboard, result: CoachResult<OutlookCoachOutput>): CoachResult<OutlookCoachOutput> {
  if (result.status === "ready") afterOutlook(dashboard, loadContext(), result.output);
  return result;
}

/** Préparation d'un invité par Bastien : mêmes analyses, comptées « préparation ». */
export function prepareSessionCoach(analysis: SessionAnalysis): Promise<CoachResult<SessionCoachOutput>> {
  return generate(sessionJob(analysis), { preparation: true }).then((result) => checkedSession(analysis, result));
}

export function prepareOutlookCoach(dashboard: Dashboard): Promise<CoachResult<OutlookCoachOutput>> {
  return generate(outlookJob(dashboard), { preparation: true }).then((result) => checkedOutlook(dashboard, result));
}

/** Relance par l'opérateur (ligne de commande) : voir `generate`. */
export function regenerateSessionCoach(analysis: SessionAnalysis): Promise<CoachResult<SessionCoachOutput>> {
  return generate(sessionJob(analysis), { preparation: true, operator: true }).then((result) => checkedSession(analysis, result));
}

export function regenerateOutlookCoach(dashboard: Dashboard): Promise<CoachResult<OutlookCoachOutput>> {
  return generate(outlookJob(dashboard), { preparation: true, operator: true }).then((result) => checkedOutlook(dashboard, result));
}

export function readOutlookCoach(dashboard: Dashboard): CoachResult<OutlookCoachOutput> {
  return cached(outlookJob(dashboard));
}

export function generateOutlookCoach(dashboard: Dashboard): Promise<CoachResult<OutlookCoachOutput>> {
  return generate(outlookJob(dashboard)).then((result) => checkedOutlook(dashboard, result));
}

/** Sorties du coach reprises par un profil de test : séances (identifiants) et conseil du jour. */
export type AdoptableOutputs = { sessions: string[]; outlook: boolean };

/**
 * Sorties à jour du profil actif (Bastien) pour ses `limit` dernières séances et le conseil du
 * jour : lecture seule, aucun appel.
 */
export function currentCoachOutputs(limit: number): AdoptableOutputs {
  const context = loadContext();
  const sessions: string[] = [];
  for (const run of context.runs.slice(-limit)) {
    const analysis = analyzeSession(run.id, context);
    if (analysis && cached(sessionJob(analysis)).status === "ready") sessions.push(run.id);
  }
  const outlook = context.runs.length > 0 && cached(outlookJob(getDashboard())).status === "ready";
  return { sessions, outlook };
}

/**
 * Profil de test (base copiée de Bastien) : les sorties à jour chez Bastien sont réétiquetées
 * avec l'empreinte de la charge utile du profil actif (vouvoyée), pour être reprises sans appel.
 * Le texte reste celui écrit pour Bastien. Renvoie le nombre de sorties reprises.
 */
export function adoptCoachOutputs(outputs: AdoptableOutputs): number {
  const repository = createCoachOutputRepository();
  const context = loadContext();
  let adopted = 0;
  const adopt = (job: Job<unknown>) => {
    const latest = repository.latest(job.kind, job.subject);
    if (!latest) return;
    repository.setInputHash(latest.id, storedHash(job));
    adopted += 1;
  };
  for (const id of outputs.sessions) {
    const analysis = analyzeSession(id, context);
    if (analysis) adopt(sessionJob(analysis) as Job<unknown>);
  }
  if (outputs.outlook) adopt(outlookJob(getDashboard()) as Job<unknown>);
  return adopted;
}

function weeklyJob(weekStart: string, zones: Parameters<typeof zoneOf>[1]): Job<WeeklyReview> {
  const payload = buildWeeklyDossier(weekStart);
  return {
    kind: "weekly",
    subject: weekStart,
    client: createClaudeAgentClient(WEEKLY_MODEL),
    promptVersion: WEEKLY_PROMPT_VERSION,
    payload,
    system: WEEKLY_SYSTEM_PROMPT,
    prompt: buildWeeklyPrompt(payload),
    schema: weeklyReviewSchema,
    jsonSchema: weeklyReviewJsonSchema as unknown as Record<string, unknown>,
    normalize: (value) => { const parsed = weeklyReviewSchema.safeParse(value); return parsed.success ? parsed.data : null; },
    zoneOf: (hr: number) => zoneOf(hr, zones),
  };
}

/** Bilan hebdomadaire (Opus) : sur bouton ou par la tâche de nuit, jamais au chargement d'une page. */
export function generateWeeklyReview(weekStart: string, zones: Parameters<typeof zoneOf>[1]): Promise<CoachResult<WeeklyReview>> {
  return generate(weeklyJob(weekStart, zones));
}

export type StoredWeeklyReview = { weekStart: string; output: WeeklyReview; model: string; createdAt: string; promptVersion: string };

/** Bilans déjà produits (lecture seule), plus récents d'abord. */
export function listWeeklyReviews(limit = 12): StoredWeeklyReview[] {
  const rows = createCoachOutputRepository().recent("weekly", limit * 3);
  const seen = new Set<string>();
  const reviews: StoredWeeklyReview[] = [];
  for (const row of rows) {
    if (seen.has(row.subject)) continue;
    const parsed = weeklyReviewSchema.safeParse(JSON.parse(row.outputJson));
    if (!parsed.success) continue;
    seen.add(row.subject);
    reviews.push({ weekStart: row.subject, output: parsed.data, model: row.model, createdAt: row.createdAt, promptVersion: row.promptVersion });
  }
  return reviews.sort((a, b) => b.weekStart.localeCompare(a.weekStart)).slice(0, limit);
}
