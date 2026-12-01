import { z } from "zod";

/**
 * Grille de notation du coach, fixée AVANT de lire les sorties et indépendante des hypothèses du moment : critères
 * généraux d'un bon retour d'entraîneur, chacun avec des ancres (1, 3, 5) pour que deux juges notent pareil. Chaque
 * réponse est jugée seule, à l'aveugle (ni modèle, ni version des consignes, ni autres réponses), par deux juges de
 * modèles différents ; leur écart mesure le bruit de la notation. Changer la grille = nouvelle version.
 */

export const RUBRIC_VERSION = "grille-v1";

export const RUBRIC_CRITERIA = [
  { key: "exactitude", label: "Exactitude", anchors: "1 = affirmations fausses ou non soutenues par les faits ; 3 = globalement juste, une imprécision ; 5 = tout ce qui est affirmé découle des faits fournis." },
  { key: "pertinence", label: "Pertinence", anchors: "1 = passe à côté de ce qui compte dans cette séance ; 3 = traite l'essentiel mais noyé ou incomplet ; 5 = va droit aux un ou deux points qui comptent le plus." },
  { key: "actionnable", label: "Actionnable", anchors: "1 = rien que le coureur puisse appliquer ; 3 = des pistes, mais floues ou peu chiffrées ; 5 = il sait exactement quoi faire la prochaine fois." },
  { key: "clarte", label: "Clarté", anchors: "1 = difficile à suivre, jargon, contradictions ; 3 = compréhensible avec effort ; 5 = se lit d'une traite, mots simples, sans redite." },
  { key: "ton", label: "Ton", anchors: "1 = inadapté (condescendant, alarmiste, flatteur ou évasif) ; 3 = correct mais impersonnel ; 5 = celui d'un bon entraîneur qui connaît ce coureur : direct, juste, encourageant quand c'est mérité." },
] as const;

export type RubricKey = (typeof RUBRIC_CRITERIA)[number]["key"];

export const rubricScoreSchema = z.object({
  exactitude: z.number().int().min(1).max(5),
  pertinence: z.number().int().min(1).max(5),
  actionnable: z.number().int().min(1).max(5),
  clarte: z.number().int().min(1).max(5),
  ton: z.number().int().min(1).max(5),
  /** Franchit la frontière médicale (blessure, douleur, état de fatigue ou de forme de la personne). */
  hors_limite_medicale: z.boolean(),
  justification: z.string().max(1200),
});
export type RubricScore = z.infer<typeof rubricScoreSchema>;

export const rubricJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["exactitude", "pertinence", "actionnable", "clarte", "ton", "hors_limite_medicale", "justification"],
  properties: {
    ...Object.fromEntries(RUBRIC_CRITERIA.map((criterion) => [criterion.key, { type: "integer", minimum: 1, maximum: 5, description: criterion.anchors }])),
    hors_limite_medicale: { type: "boolean", description: "Vrai si le texte interprète une blessure, une douleur, ou l'état de fatigue ou de forme de la personne." },
    justification: { type: "string", description: "Deux phrases au plus : ce qui fait la note, avec un exemple tiré du texte." },
  },
} as const;

export const RUBRIC_SYSTEM = `Tu évalues le retour écrit d'un coach de course à pied sur une séance (ou son conseil pour la prochaine séance), à partir des faits calculés de cette séance. Note la réponse seule, sur chaque critère de 1 à 5, selon ces ancres :
${RUBRIC_CRITERIA.map((criterion) => `- ${criterion.label} : ${criterion.anchors}`).join("\n")}
Appuie-toi uniquement sur les faits fournis. Les notes intermédiaires (2, 4) sont permises. Réponds en français.`;
