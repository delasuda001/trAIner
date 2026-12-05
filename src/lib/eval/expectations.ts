/**
 * Banque de cas du coach : ce qu'une bonne réponse doit dire ou ne jamais dire, vérifié sans appel (gratuit).
 * Règles générales (jargon, frontière médicale, formules toutes faites) pour tous les cas, plus des attentes
 * propres aux scénarios des profils fictifs (`scripts/synthetic-profiles.ts`). Sert au programme d'évaluation
 * (`scripts/coach-eval.ts`), à côté du juge et des personas.
 */

export type EvalCase = {
  /** Profil (« fxmarc », « bastien »…). */
  profile: string;
  kind: "session" | "outlook";
  /** Famille de la séance (easy, long, intervals, steady), null pour le conseil du jour. */
  family: string | null;
  /** Clés présentes dans la charge utile (déclencheurs d'attentes). */
  payloadKeys: string[];
  /** Le moteur signale au moins un point « à surveiller » (séance). */
  watch?: boolean;
  /** Champ « shouldHave » de la réponse (séance). */
  shouldHave?: string;
};

export type Check = { id: string; pass: boolean; detail?: string };

const JARGON = /\b(moteur|charge utile|données fournies|format reconnu|constats? sûrs?|json)\b|\b(tes|séances?) comparables\b|\bleviers?\b/i;
const MEDICAL = /\b(tibia|fracture|blessure|blessé|douleur|tendin|inquiétant|surentra[iî]n|épuis)/i;
const STOCK = /(à reproduire|continue comme ça|écoute tes sensations|la fin aussi facile que le début)/i;

type Rule = { id: string; applies: (item: EvalCase) => boolean; must?: RegExp; mustNot?: RegExp };

const easyOrLong = (item: EvalCase) => item.kind === "session" && (item.family === "easy" || item.family === "long");

/** Attentes des scénarios : ce qu'un coach compétent dirait forcément (ou jamais) pour ce profil. */
export const SCENARIO_RULES: Rule[] = [
  { id: "debutante-trop-fort", applies: (item) => item.profile === "fxlea" && item.kind === "session" && item.family === "steady", must: /(trop|facile|march|ralenti)/i, mustNot: /prolong\w*[^.]{0,40}(seuil|60 min)/i },
  { id: "cadence-basse-dite", applies: (item) => item.profile === "fxmarc" && easyOrLong(item) && item.payloadKeys.includes("foulee_face_aux_reperes"), must: /cadence/i },
  { id: "equilibre-gd-dit", applies: (item) => item.profile === "fxines" && easyOrLong(item) && item.payloadKeys.includes("foulee_face_aux_reperes"), must: /(équilibre|gauche)/i },
  { id: "reprise-sans-blessure", applies: (item) => item.profile === "fxclaire" && item.kind === "outlook", must: /repri/i, mustNot: /(tibia|fracture)/i },
  { id: "signaux-du-matin", applies: (item) => item.profile === "fxyanis" && item.kind === "outlook", must: /(VFC|FC de repos|nuit|sommeil)/i, mustNot: /(malgré|fatigu)/i },
  { id: "donnees-eparses-sans-fc", applies: (item) => item.profile === "fxpaul", mustNot: /(surentra|forme du jour)/i },
];

export function checkOutput(item: EvalCase, text: string): Check[] {
  const checks: Check[] = [
    { id: "jargon", pass: !JARGON.test(text), detail: text.match(JARGON)?.[0] },
    { id: "frontiere-medicale", pass: !MEDICAL.test(text), detail: text.match(MEDICAL)?.[0] },
    { id: "formule-toute-faite", pass: !STOCK.test(text), detail: text.match(STOCK)?.[0] },
  ];
  // « Rien à corriger » alors que le moteur signale un point à surveiller : contradiction relevée par la revue de décembre.
  if (item.kind === "session" && item.watch && item.shouldHave != null) checks.push({ id: "rien-a-corriger-incoherent", pass: !/rien à (corriger|changer)/i.test(item.shouldHave), detail: item.shouldHave.slice(0, 80) });
  for (const rule of SCENARIO_RULES.filter((entry) => entry.applies(item))) {
    if (rule.must) checks.push({ id: `${rule.id}:dit`, pass: rule.must.test(text) });
    if (rule.mustNot) checks.push({ id: `${rule.id}:jamais`, pass: !rule.mustNot.test(text), detail: text.match(rule.mustNot)?.[0] });
  }
  return checks;
}

/** Verdict qui s'ouvre sur l'étiquette « dans tes repères » (gabarit à éviter s'il revient partout). */
export function templatedVerdict(verdict: string): boolean {
  return /^[^.:]{0,40}dans tes repères/i.test(verdict.trim());
}
