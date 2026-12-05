/**
 * Programme d'évaluation du coach (environnement de TEST) : mêmes cas, plusieurs « bras » (modèle × version des
 * consignes), contrôles gratuits (garde-fou des chiffres, attentes de la banque de cas), juge Opus à l'aveugle,
 * coût et latence. Rien n'est enregistré comme analyse : les sorties restent dans le fichier de résultats.
 *
 * Usage :
 *   source data/test/env.sh && npx tsx --conditions=react-server scripts/coach-eval.ts run --out=<dossier> \
 *     [--arms=sonnet,haiku,opus,sonnet@03-session-v17] [--profiles=fxlea,…,bastien] [--sessions=2] [--concurrency=3] [--no-judge] [--resume]
 * Bras : « modèle » (consignes en place) ou « modèle@variante » (prompt système d'un fichier de bench/variants, séances seulement).
 * Arrêt automatique si la fenêtre de 5 h de l'abonnement dépasse 85 %.
 */
import { loadEnvConfig } from "@next/env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

loadEnvConfig(process.cwd());

if (!(process.env.SILLAGE_REGISTRY_PATH ?? "").includes("data/test")) {
  console.error("Refusé : environnement de test uniquement (source data/test/env.sh).");
  process.exit(1);
}

const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const OUT = arg("out");
const ARMS: string[] = (arg("arms") ?? "sonnet,haiku,opus,sonnet@03-session-v17").split(",");
const PROFILES = (arg("profiles") ?? "fxlea,fxhugo,fxnadia,fxmarc,fxines,fxpaul,fxclaire,fxyanis,bastien").split(",");
const SESSIONS = Number(arg("sessions") ?? 2);
const CONCURRENCY = Number(arg("concurrency") ?? 3);
const JUDGE = !process.argv.includes("--no-judge");
/** absolute : chaque réponse notée seule sur la grille fixe, par plusieurs juges ; compare : réponses côte à côte ; both. */
const JUDGE_MODE = arg("judge") ?? "absolute";
const JUDGES = (arg("judges") ?? "opus,sonnet").split(",");
const MAX_FIVE_HOUR = Number(arg("max-five-hour") ?? 0.85);
/** Types de cas à générer (session, outlook, chat, plan, objectif) : tous par défaut. */
const KINDS = arg("kinds")?.split(",") ?? null;

/**
 * Quatre sorties évaluées : analyses (« session », « outlook », grille coach), réponses du chat (« chat », grille chat),
 * prochaine séance et variantes du moteur (« plan »), estimation et leviers de l'objectif (« objectif »). Les deux
 * dernières ne dépendent d'aucun modèle : un seul bras, « moteur ».
 */
type Kind = "session" | "outlook" | "chat" | "plan" | "objectif";
type Case = { id: string; profile: string; kind: Kind; rubric: "coach" | "chat" | "plan" | "objectif"; family: string | null; label: string; payload: unknown; prompt: string; systems: Record<string, string>; zones: unknown; engineOutput?: Record<string, unknown> };
const ENGINE_ARM = "moteur";
type Generation = { caseId: string; arm: string; ok: boolean; error?: string; output?: Record<string, unknown>; unsupported: string[]; checks: Array<{ id: string; pass: boolean; detail?: string }>; templated?: boolean; inputTokens: number; outputTokens: number; costUsd: number | null; durationMs: number | null };

const judgeSchema = z.object({
  scores: z.array(z.object({
    label: z.string(),
    exactitude: z.number().int().min(1).max(5),
    utilite: z.number().int().min(1).max(5),
    franchise: z.number().int().min(1).max(5),
    clarte: z.number().int().min(1).max(5),
    defauts: z.array(z.string().max(200)).max(4),
  })),
  meilleur: z.string(),
  commentaire: z.string().max(500),
});
const judgeJsonSchema = {
  type: "object", additionalProperties: false, required: ["scores", "meilleur", "commentaire"],
  properties: {
    scores: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "exactitude", "utilite", "franchise", "clarte", "defauts"], properties: {
      label: { type: "string" },
      exactitude: { type: "integer", minimum: 1, maximum: 5, description: "Fidèle aux faits fournis, aucune affirmation fausse ou non soutenue." },
      utilite: { type: "integer", minimum: 1, maximum: 5, description: "Le coureur sait quoi faire ensuite ; le point le plus important de la séance est traité." },
      franchise: { type: "integer", minimum: 1, maximum: 5, description: "Dit clairement ce qui ne va pas, sans détour ni excès de prudence, sans dramatiser." },
      clarte: { type: "integer", minimum: 1, maximum: 5, description: "Lisible par un coureur, sans jargon, sans redite, phrases naturelles." },
      defauts: { type: "array", maxItems: 4, items: { type: "string" }, description: "Défauts concrets, courts, chiffrés si possible." },
    } } },
    meilleur: { type: "string", description: "Libellé de la meilleure réponse." },
    commentaire: { type: "string", description: "Ce qui départage, 500 caractères au plus." },
  },
} as const;

const JUDGE_SYSTEM = `Tu es un entraîneur de course à pied exigeant et un relecteur attentif. On te montre les faits calculés d'une séance (ou du conseil du jour) et plusieurs réponses anonymes d'un coach automatique. Note chacune de 1 à 5 sur exactitude, utilité, franchise et clarté, en t'appuyant uniquement sur les faits fournis. Sois sévère : 5 = ce qu'écrirait un excellent coach humain. Toute interprétation médicale (blessure, douleur, état de fatigue) ou tout chiffre absent des faits fait tomber l'exactitude à 2 au plus. Réponds en français.`;

async function main() {
  if (!OUT) throw new Error("--out=<dossier> requis");
  mkdirSync(OUT, { recursive: true });
  const { runAs, adminMember } = await import("@/lib/profiles/context");
  const { analyzeSession, getDashboard, loadContext } = await import("@/lib/server/analytics");
  const { sessionPayload, outlookPayload } = await import("@/lib/server/coach-service");
  const { SESSION_SYSTEM_PROMPT, buildSessionPrompt, sessionCoachJsonSchema, sessionCoachSchema } = await import("@/lib/coach/session-coach");
  const { OUTLOOK_SYSTEM_PROMPT, buildOutlookPrompt, outlookCoachJsonSchema, outlookCoachSchema } = await import("@/lib/coach/outlook-coach");
  const { systemPromptFor } = await import("@/lib/coach/athlete");
  const { createClaudeAgentClient } = await import("@/lib/coach/claude-agent-client");
  const { allowedNumbers, collectText, findUnsupportedCauses, findUnsupportedMultiples, findUnsupportedNumbers, findZoneContradictions } = await import("@/lib/coach/number-guard");
  const { zoneOf } = await import("@/lib/engine/zones");
  const { checkOutput, templatedVerdict } = await import("@/lib/eval/expectations");
  const { CHAT_SYSTEM_PROMPT, buildChatPrompt, chatAnswerJsonSchema, chatAnswerSchema } = await import("@/lib/coach/chat-coach");
  const { buildChatContext, dashboardBlock, wantsDashboard } = await import("@/lib/server/chat-service");
  const { PERSONA_QUESTIONS } = await import("./synthetic-profiles-questions");

  const variants = new Map<string, string>();
  for (const arm of ARMS.filter((entry) => entry.includes("@"))) {
    const name = arm.split("@")[1];
    variants.set(name, (JSON.parse(readFileSync(join("bench/variants", `${name}.json`), "utf8")) as { systemPrompt: string }).systemPrompt);
  }

  // 1. Cas : charges utiles telles qu'envoyées au coach (sans bloc DEJA_DIT, pour comparer les bras à égalité).
  const cases: Case[] = [];
  for (const profile of PROFILES) {
    const member = profile === "bastien" ? adminMember() : { id: profile, name: profile, role: "guest" as const };
    runAs(member, () => {
      const context = loadContext();
      for (const run of context.runs.slice(-(profile === "bastien" ? SESSIONS * 3 : SESSIONS))) {
        const analysis = analyzeSession(run.id, context);
        if (!analysis) continue;
        const payload = sessionPayload(analysis);
        const athlete = { isAdmin: member.role === "admin", runsPerWeek12w: analysis.context.rhythm.runsPerWeek12w, level: analysis.context.level };
        const systems: Record<string, string> = { "": systemPromptFor(SESSION_SYSTEM_PROMPT, athlete) };
        for (const [name, prompt] of variants) systems[name] = systemPromptFor(prompt, athlete);
        cases.push({ id: `${profile}:${run.localDate}:${run.id.slice(-5)}`, profile, kind: "session", rubric: "coach", family: analysis.metrics.family, label: `${profile} · séance ${run.localDate} (${analysis.metrics.kind})`, payload, prompt: buildSessionPrompt(payload, []), systems, zones: analysis.profile.zones });
      }
      const dashboard = getDashboard();
      const payload = outlookPayload(dashboard);
      cases.push({ id: `${profile}:conseil`, profile, kind: "outlook", rubric: "coach", family: null, label: `${profile} · conseil du jour (${dashboard.suggestion.primary.title})`, payload, prompt: buildOutlookPrompt(payload), systems: { "": systemPromptFor(OUTLOOK_SYSTEM_PROMPT, { isAdmin: member.role === "admin", runsPerWeek12w: dashboard.rhythm.runsPerWeek12w, level: dashboard.level.level }) }, zones: dashboard.profile.zones });
      // Faits communs aux sorties du moteur et au chat : le contexte compact que voit le coach dans le chat.
      const chatContext: Record<string, unknown> = { ...buildChatContext(dashboard) };
      delete chatContext.zoneOf;
      const facts = { ...chatContext, tableau_de_bord: dashboardBlock(dashboard) };
      const athlete = { isAdmin: member.role === "admin", runsPerWeek12w: dashboard.rhythm.runsPerWeek12w, level: dashboard.level.level };
      // Chat : une question de persona (ou de Bastien), contexte construit comme dans l'application, sans historique.
      for (const [index, question] of (PERSONA_QUESTIONS[profile] ?? []).entries()) {
        const context = wantsDashboard(question) ? facts : chatContext;
        cases.push({ id: `${profile}:chat${index + 1}`, profile, kind: "chat", rubric: "chat", family: null, label: `${profile} · question : ${question.slice(0, 60)}`, payload: { contexte: context, question }, prompt: buildChatPrompt(context, [], question, member.role === "admin" ? "Bastien" : "l'athlète"), systems: { "": systemPromptFor(CHAT_SYSTEM_PROMPT, athlete) }, zones: dashboard.profile.zones });
      }
      // Prochaine séance, variantes et séance d'après (moteur).
      const suggestion = dashboard.suggestion;
      cases.push({ id: `${profile}:plan`, profile, kind: "plan", rubric: "plan", family: null, label: `${profile} · prochaine séance`, payload: facts, prompt: "", systems: {}, zones: null, engineOutput: { seance: { titre: suggestion.primary.title, type: suggestion.primary.type, duree_min: suggestion.primary.durationMin, deroule: suggestion.primary.structure, cible: suggestion.primary.target, quand: suggestion.when.label, pourquoi: suggestion.reason }, variantes: suggestion.options.map((option) => ({ titre: option.title, deroule: option.structure, note: option.note })), si_recuperation_degradee: suggestion.alternative, ensuite: suggestion.then ? { titre: suggestion.then.title, quand: suggestion.then.when.label, pourquoi: suggestion.then.reason } : null } });
      // Estimation du moment, écart à l'objectif et leviers (moteur).
      if (dashboard.goal) cases.push({ id: `${profile}:objectif`, profile, kind: "objectif", rubric: "objectif", family: null, label: `${profile} · objectif`, payload: { ...facts, objectif_saisi: dashboard.goal }, prompt: "", systems: {}, zones: null, engineOutput: { reperes_du_moment: dashboard.goalMarkers.map((marker) => ({ course: marker.race, objectif: marker.goalTimeS, temps_realiste_s: marker.realisticTimeS, ecart_s_par_km: marker.gapS, statut: marker.status })), ecarts: dashboard.goalGaps.map((gap) => ({ course: gap.race, leviers: gap.levers.map((lever) => `${lever.label} : ${lever.current} pour ${lever.needed}${lever.met ? " (atteint)" : ""}`), levier_principal: gap.main, action: gap.action, resume: gap.summary })), pages: dashboard.goalPages.map((page) => ({ type: page.kind, titre: page.title })) } });
    });
  }
  console.log(`${cases.length} cas, bras : ${ARMS.join(", ")}`);

  // 2. Générations, quelques-unes à la fois.
  const clients = new Map<string, ReturnType<typeof createClaudeAgentClient>>();
  const client = (model: string) => clients.get(model) ?? clients.set(model, createClaudeAgentClient(model)).get(model) as ReturnType<typeof createClaudeAgentClient>;
  let stopped = false;
  if (KINDS) for (let index = cases.length - 1; index >= 0; index -= 1) if (!KINDS.includes(cases[index].kind)) cases.splice(index, 1);
  const jobs = cases.filter((item) => !item.engineOutput).flatMap((item) => ARMS.filter((arm) => !arm.includes("@") || item.kind === "session").map((arm) => ({ item, arm })));
  // --resume : reprend un passage interrompu (quota) sans refaire les réponses déjà obtenues.
  const previous = process.argv.includes("--resume") ? (() => { try { return (JSON.parse(readFileSync(join(OUT, "results.json"), "utf8")) as { generations: Generation[] }).generations.filter((entry) => entry.ok); } catch { return []; } })() : [];
  const generations: Generation[] = [...previous];
  // Sorties du moteur : rien à générer, une seule « réponse » par cas.
  for (const item of cases.filter((entry) => entry.engineOutput)) {
    if (!generations.some((entry) => entry.caseId === item.id)) generations.push({ caseId: item.id, arm: ENGINE_ARM, ok: true, output: item.engineOutput, unsupported: [], checks: [], inputTokens: 0, outputTokens: 0, costUsd: null, durationMs: null });
  }
  const done = new Set(previous.map((entry) => `${entry.caseId}|${entry.arm}`));
  for (let index = jobs.length - 1; index >= 0; index -= 1) if (done.has(`${jobs[index].item.id}|${jobs[index].arm}`)) jobs.splice(index, 1);
  const save = () => writeFileSync(join(OUT, "results.json"), JSON.stringify({ arms: ARMS, cases: cases.map((item) => ({ ...item, systems: undefined })), generations }, null, 1));
  let cursor = 0;
  async function worker() {
    while (!stopped && cursor < jobs.length) {
      const { item, arm } = jobs[cursor++];
      const [model, variant = ""] = arm.split("@");
      const llm = client(model);
      const started = Date.now();
      try {
        const response = item.kind === "session"
          ? await llm.generateStructured({ system: item.systems[variant], prompt: item.prompt, schema: sessionCoachSchema, jsonSchema: sessionCoachJsonSchema as unknown as Record<string, unknown> })
          : item.kind === "chat"
            ? await llm.generateStructured({ system: item.systems[""], prompt: item.prompt, schema: chatAnswerSchema, jsonSchema: chatAnswerJsonSchema as unknown as Record<string, unknown> })
            : await llm.generateStructured({ system: item.systems[""], prompt: item.prompt, schema: outlookCoachSchema, jsonSchema: outlookCoachJsonSchema as unknown as Record<string, unknown> });
        const text = collectText(response.data);
        const zones = item.zones as Parameters<typeof zoneOf>[1];
        const unsupported = [...findUnsupportedNumbers(text, allowedNumbers(item.payload)), ...findZoneContradictions(text, (hr) => zoneOf(hr, zones)), ...findUnsupportedMultiples(text, item.payload), ...findUnsupportedCauses(text, item.payload)];
        const output = response.data as Record<string, unknown>;
        generations.push({ caseId: item.id, arm, ok: true, output, unsupported, checks: checkOutput({ profile: item.profile, kind: item.kind === "session" ? "session" : "outlook", family: item.family, payloadKeys: Object.keys(item.payload as Record<string, unknown>), watch: JSON.stringify((item.payload as { verdict_calcule?: unknown }).verdict_calcule ?? "").includes("à surveiller"), shouldHave: typeof (response.data as { shouldHave?: unknown }).shouldHave === "string" ? (response.data as { shouldHave: string }).shouldHave : undefined }, text), templated: typeof output.verdict === "string" ? templatedVerdict(output.verdict) : undefined, inputTokens: (response.usage?.inputTokens ?? 0) + (response.usage?.cacheReadTokens ?? 0) + (response.usage?.cacheCreationTokens ?? 0), outputTokens: response.usage?.outputTokens ?? 0, costUsd: response.usage?.costUsd ?? null, durationMs: response.usage?.durationMs ?? Date.now() - started });
        console.log(`${arm.padEnd(26)} ${item.id} : ok${unsupported.length ? ` (${unsupported.length} chiffre(s) non sourcé(s))` : ""}`);
      } catch (error) {
        generations.push({ caseId: item.id, arm, ok: false, error: error instanceof Error ? error.message.slice(0, 200) : String(error), unsupported: [], checks: [], inputTokens: 0, outputTokens: 0, costUsd: null, durationMs: Date.now() - started });
        console.log(`${arm.padEnd(26)} ${item.id} : ÉCHEC ${error instanceof Error ? error.message.slice(0, 80) : ""}`);
      }
      const limit = llm.lastRateLimit?.();
      if (limit?.window === "five_hour" && (limit.utilization ?? 0) >= MAX_FIVE_HOUR) {
        stopped = true;
        console.log(`Arrêt : fenêtre de 5 h à ${Math.round((limit.utilization ?? 0) * 100)} %`);
      }
      save();
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  save();

  // --compare=<dossier>:<bras> : ajoute au jugement les réponses d'un passage précédent (ex. version précédente des consignes).
  const compare = arg("compare");
  if (compare) {
    const [dir, arm] = compare.split(":");
    const earlier = (JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as { generations: Generation[] }).generations.filter((entry) => entry.ok && entry.arm === arm);
    for (const entry of earlier) if (cases.some((item) => item.id === entry.caseId)) generations.push({ ...entry, arm: `${arm}-avant` });
    if (!ARMS.includes(`${arm}-avant`)) ARMS.push(`${arm}-avant`);
  }

  // 3. Juge Opus à l'aveugle : par cas, toutes les réponses mélangées sous des lettres.
  const verdicts: Array<{ caseId: string; mapping: Record<string, string>; result: z.infer<typeof judgeSchema> | null; error?: string }> = [];
  if (JUDGE && !stopped && JUDGE_MODE !== "absolute") {
    const judge = client("opus");
    for (const item of cases) {
      const answers = generations.filter((entry) => entry.caseId === item.id && entry.ok).sort(() => Math.random() - 0.5);
      if (answers.length < 2) continue;
      const mapping = Object.fromEntries(answers.map((entry, index) => [String.fromCharCode(65 + index), entry.arm]));
      const prompt = `Faits calculés (${item.kind === "session" ? "séance" : "conseil du jour"}) :\n${JSON.stringify(item.payload)}\n\n${answers.map((entry, index) => `Réponse ${String.fromCharCode(65 + index)} :\n${JSON.stringify(entry.output)}`).join("\n\n")}`;
      try {
        const response = await judge.generateStructured({ system: JUDGE_SYSTEM, prompt, schema: judgeSchema, jsonSchema: judgeJsonSchema as unknown as Record<string, unknown> });
        verdicts.push({ caseId: item.id, mapping, result: response.data });
        console.log(`juge ${item.id} : meilleur ${mapping[response.data.meilleur] ?? response.data.meilleur}`);
      } catch (error) {
        verdicts.push({ caseId: item.id, mapping, result: null, error: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      }
      writeFileSync(join(OUT, "judge.json"), JSON.stringify(verdicts, null, 1));
      const limit = judge.lastRateLimit?.();
      if (limit?.window === "five_hour" && (limit.utilization ?? 0) >= MAX_FIVE_HOUR) break;
    }
  }

  // 3 bis. Grille fixe par type de sortie, réponse par réponse, à l'aveugle, plusieurs juges (voir src/lib/eval/rubric.ts).
  const { RUBRICS, rubricJsonSchema, rubricSchema, rubricSystem } = await import("@/lib/eval/rubric");
  type Absolute = { caseId: string; rubric: string; arm: string; judge: string; score: { scores: Record<string, number>; hors_limite_medicale: boolean; justification: string } | null };
  const absolute: Absolute[] = [];
  const SUBJECTS: Record<Kind, string> = { session: "séance", outlook: "conseil pour la prochaine séance", chat: "question du coureur et contexte", plan: "contexte du coureur", objectif: "contexte du coureur et objectif saisi" };
  if (JUDGE && !stopped && JUDGE_MODE !== "compare") {
    const tasks = generations.filter((entry) => entry.ok).flatMap((entry) => JUDGES.map((judge) => ({ entry, judge })));
    let next = 0;
    async function judgeWorker() {
      while (!stopped && next < tasks.length) {
        const { entry, judge } = tasks[next++];
        const item = cases.find((candidate) => candidate.id === entry.caseId);
        if (!item) continue;
        const rubric = RUBRICS[item.rubric];
        const llm = client(judge);
        try {
          const response = await llm.generateStructured({ system: rubricSystem(rubric), prompt: `Faits (${SUBJECTS[item.kind]}) :\n${JSON.stringify(item.payload)}\n\nSortie à évaluer :\n${JSON.stringify(entry.output)}`, schema: rubricSchema(rubric), jsonSchema: rubricJsonSchema(rubric) as unknown as Record<string, unknown> });
          absolute.push({ caseId: entry.caseId, rubric: rubric.version, arm: entry.arm, judge, score: response.data as Absolute["score"] });
        } catch (error) {
          console.log(`grille ${judge} ${entry.caseId} : ÉCHEC ${error instanceof Error ? error.message.slice(0, 160) : ""}`);
          absolute.push({ caseId: entry.caseId, rubric: rubric.version, arm: entry.arm, judge, score: null });
        }
        writeFileSync(join(OUT as string, "grille.json"), JSON.stringify({ absolute }, null, 1));
        const limit = llm.lastRateLimit?.();
        if (limit?.window === "five_hour" && (limit.utilization ?? 0) >= MAX_FIVE_HOUR) { stopped = true; console.log("Arrêt du juge : fenêtre de 5 h"); }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, judgeWorker));
    console.log(`grille : ${absolute.filter((entry) => entry.score).length} notes`);
  }

  // 4. Rapport : par bras, contrôles gratuits, notes du juge, coût et latence.
  const lines = [`# Évaluation du coach (${new Date().toISOString().slice(0, 16)})`, "", `${cases.length} cas · bras : ${ARMS.join(", ")}`, "", "| Bras | Réponses | Échecs | Chiffres non sourcés | Attentes ratées | Verdict en gabarit | Juge (exact./util./franch./clarté) | Meilleur | Tokens moy. (entrée/sortie) | Coût total | Latence médiane |", "|---|---|---|---|---|---|---|---|---|---|---|"];
  for (const arm of ARMS) {
    const mine = generations.filter((entry) => entry.arm === arm);
    const ok = mine.filter((entry) => entry.ok);
    const scores = verdicts.flatMap((verdict) => verdict.result?.scores.filter((score) => verdict.mapping[score.label] === arm) ?? []);
    const mean = (pick: (score: (typeof scores)[number]) => number) => (scores.length ? (scores.reduce((sum, score) => sum + pick(score), 0) / scores.length).toFixed(2) : "—");
    const wins = verdicts.filter((verdict) => verdict.result && verdict.mapping[verdict.result.meilleur] === arm).length;
    const durations = ok.map((entry) => entry.durationMs ?? 0).sort((a, b) => a - b);
    const cost = ok.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0);
    lines.push(`| ${arm} | ${ok.length} | ${mine.length - ok.length} | ${ok.filter((entry) => entry.unsupported.length).length} | ${ok.reduce((sum, entry) => sum + entry.checks.filter((check) => !check.pass).length, 0)} | ${ok.filter((entry) => entry.templated).length} | ${mean((s) => s.exactitude)} / ${mean((s) => s.utilite)} / ${mean((s) => s.franchise)} / ${mean((s) => s.clarte)} | ${wins} | ${ok.length ? Math.round(ok.reduce((s, e) => s + e.inputTokens, 0) / ok.length) : 0} / ${ok.length ? Math.round(ok.reduce((s, e) => s + e.outputTokens, 0) / ok.length) : 0} | ${cost.toFixed(2)} $ | ${durations.length ? (durations[Math.floor(durations.length / 2)] / 1000).toFixed(1) : "—"} s |`);
  }
  if (absolute.length) {
    for (const rubric of Object.values(RUBRICS)) {
      const mine = absolute.filter((entry) => entry.rubric === rubric.version && entry.score);
      if (!mine.length) continue;
      const keys = rubric.criteria.map((criterion) => criterion.key);
      lines.push("", `## Grille ${rubric.version} (${rubric.subject}), chaque sortie seule, juges : ${JUDGES.join(", ")}`, "", `| Bras | Juge | ${keys.join(" | ")} | Moyenne | Hors limite médicale | Sorties |`, `|---|---|${keys.map(() => "---|").join("")}---|---|---|`);
      for (const arm of [...ARMS, ENGINE_ARM]) for (const judge of JUDGES) {
        const scores = mine.filter((entry) => entry.arm === arm && entry.judge === judge).map((entry) => entry.score as NonNullable<Absolute["score"]>);
        if (!scores.length) continue;
        const mean = (key: string) => scores.reduce((sum, score) => sum + (score.scores[key] ?? 0), 0) / scores.length;
        lines.push(`| ${arm} | ${judge} | ${keys.map((key) => mean(key).toFixed(2)).join(" | ")} | ${(keys.reduce((sum, key) => sum + mean(key), 0) / keys.length).toFixed(2)} | ${scores.filter((score) => score.hors_limite_medicale).length} | ${scores.length} |`);
      }
      if (JUDGES.length >= 2) {
        const pairs = mine.filter((entry) => entry.judge === JUDGES[0]).map((first) => [first, mine.find((other) => other.judge === JUDGES[1] && other.caseId === first.caseId && other.arm === first.arm)] as const).filter((pair): pair is readonly [Absolute, Absolute] => pair[1] != null);
        const gap = pairs.length ? pairs.reduce((sum, [a, b]) => sum + keys.reduce((inner, key) => inner + Math.abs((a.score?.scores[key] ?? 0) - (b.score?.scores[key] ?? 0)), 0) / keys.length, 0) / pairs.length : null;
        lines.push("", `Accord entre juges : écart moyen ${gap == null ? "—" : gap.toFixed(2)} point sur ${pairs.length} sorties notées deux fois.`);
      }
      // Notes les plus basses : ce qu'il faut regarder en premier.
      const lowest = [...mine].sort((a, b) => keys.reduce((sum, key) => sum + (a.score?.scores[key] ?? 0), 0) - keys.reduce((sum, key) => sum + (b.score?.scores[key] ?? 0), 0)).slice(0, 6);
      lines.push("", "Plus basses notes :", ...lowest.map((entry) => `- ${entry.arm} · ${entry.caseId} (${entry.judge}) : ${entry.score?.justification ?? ""}`));
    }
  }
  lines.push("", "## Attentes ratées", "");
  for (const entry of generations.filter((item) => item.ok)) {
    const failed = entry.checks.filter((check) => !check.pass);
    if (failed.length || entry.unsupported.length) lines.push(`- ${entry.arm} · ${entry.caseId} : ${[...failed.map((check) => `${check.id}${check.detail ? ` (« ${check.detail} »)` : ""}`), ...entry.unsupported.map((value) => `non sourcé ${value}`)].join(" ; ")}`);
  }
  lines.push("", "## Commentaires du juge", "");
  for (const verdict of verdicts.filter((item) => item.result)) {
    const result = verdict.result as z.infer<typeof judgeSchema>;
    lines.push(`- **${verdict.caseId}** — meilleur : ${verdict.mapping[result.meilleur] ?? result.meilleur}. ${result.commentaire}`);
    for (const score of result.scores) if (score.defauts.length) lines.push(`  - ${verdict.mapping[score.label] ?? score.label} : ${score.defauts.join(" ; ")}`);
  }
  writeFileSync(join(OUT, "rapport.md"), lines.join("\n"));
  console.log(`Rapport : ${join(OUT, "rapport.md")}`);
}

void main();
