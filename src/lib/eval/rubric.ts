import { z } from "zod";

/**
 * Grilles de notation, fixées AVANT de lire les sorties et indépendantes des hypothèses du moment : critères
 * généraux, chacun avec des ancres (1, 3, 5) pour que deux juges notent pareil. Chaque sortie est jugée seule, à
 * l'aveugle (ni modèle, ni version, ni autres réponses), par deux juges de modèles différents ; leur écart mesure le
 * bruit de la notation. Quatre sorties de l'application, quatre grilles :
 * - « coach » : analyse d'une séance et conseil du jour (texte du coach) ;
 * - « chat » : réponse du coach à une question ;
 * - « plan » : prochaine séance proposée par le moteur, ses variantes B/C et la séance d'après ;
 * - « objectif » : estimation du moment, écart à l'objectif et leviers proposés par le moteur.
 * Changer une grille = nouvelle version.
 */

type Criterion = { key: string; label: string; anchors: string };
export type Rubric = { name: string; version: string; subject: string; criteria: Criterion[] };

const CLARITY: Criterion = { key: "clarte", label: "Clarté", anchors: "1 = difficile à suivre, jargon, contradictions ; 3 = compréhensible avec effort ; 5 = se comprend d'une traite, mots simples, sans redite." };

export const RUBRICS: Record<"coach" | "chat" | "plan" | "objectif", Rubric> = {
  coach: {
    name: "coach", version: "coach-v1", subject: "le retour écrit d'un coach de course à pied sur une séance (ou son conseil pour la prochaine séance)",
    criteria: [
      { key: "exactitude", label: "Exactitude", anchors: "1 = affirmations fausses ou non soutenues par les faits ; 3 = globalement juste, une imprécision ; 5 = tout ce qui est affirmé découle des faits fournis." },
      { key: "pertinence", label: "Pertinence", anchors: "1 = passe à côté de ce qui compte ; 3 = traite l'essentiel mais noyé ou incomplet ; 5 = va droit aux un ou deux points qui comptent le plus." },
      { key: "actionnable", label: "Actionnable", anchors: "1 = rien que le coureur puisse appliquer ; 3 = des pistes floues ou peu précises ; 5 = il sait exactement quoi faire ensuite." },
      CLARITY,
      { key: "ton", label: "Ton", anchors: "1 = inadapté (condescendant, alarmiste, flatteur ou évasif) ; 3 = correct mais impersonnel ; 5 = celui d'un bon entraîneur qui connaît ce coureur." },
    ],
  },
  chat: {
    name: "chat", version: "chat-v1", subject: "la réponse d'un coach de course à pied à la question d'un coureur",
    criteria: [
      { key: "exactitude", label: "Exactitude", anchors: "1 = affirmations fausses ou non soutenues par le contexte ; 3 = globalement juste, une imprécision ; 5 = tout découle du contexte ou de connaissances d'entraînement solides." },
      { key: "repond", label: "Répond à la question", anchors: "1 = répond à côté ; 3 = répond en partie ou noie la réponse ; 5 = la réponse est claire dès la première phrase." },
      { key: "actionnable", label: "Actionnable", anchors: "1 = rien d'applicable ; 3 = des pistes floues ; 5 = le coureur sait quoi faire." },
      CLARITY,
      { key: "ton", label: "Ton", anchors: "1 = inadapté ; 3 = correct mais impersonnel ; 5 = celui d'un bon entraîneur qui connaît ce coureur." },
    ],
  },
  plan: {
    name: "plan", version: "plan-v1", subject: "la prochaine séance proposée à un coureur par un planificateur automatique, avec ses variantes (plans B et C) et la séance d'après",
    criteria: [
      { key: "pertinence", label: "Bonne séance au bon moment", anchors: "1 = séance inadaptée à ce que montrent ses dernières séances et son contexte ; 3 = défendable mais pas la plus utile ; 5 = ce qu'un bon entraîneur proposerait maintenant." },
      { key: "progressivite", label: "Progressivité et prudence", anchors: "1 = saut de charge, d'intensité ou de durée risqué, ou récupération ignorée ; 3 = acceptable avec une réserve ; 5 = dosage prudent et cohérent avec l'historique." },
      { key: "adaptation", label: "Adaptation au coureur", anchors: "1 = ignore son niveau, son objectif ou ses contraintes ; 3 = en partie adapté ; 5 = taillé pour ce coureur." },
      { key: "variantes", label: "Variantes utiles", anchors: "1 = variantes absentes quand elles seraient utiles, ou inutiles ; 3 = variantes correctes mais proches ou peu motivées ; 5 = vraies alternatives, chacune avec un intérêt clair." },
      CLARITY,
    ],
  },
  objectif: {
    name: "objectif", version: "objectif-v1", subject: "l'estimation du niveau du moment d'un coureur, l'écart à son objectif et les leviers proposés par un outil automatique",
    criteria: [
      { key: "realisme", label: "Réalisme de l'estimation", anchors: "1 = estimation sans rapport avec ses données ; 3 = plausible mais fragile ou mal expliquée ; 5 = crédible et fondée sur ses données." },
      { key: "leviers", label: "Bon levier principal", anchors: "1 = le levier mis en avant n'est pas celui qui limite ce coureur ; 3 = défendable ; 5 = c'est clairement ce qui le rapprochera le plus de son objectif." },
      { key: "actionnable", label: "Actionnable", anchors: "1 = rien d'applicable ; 3 = action floue ; 5 = action chiffrée, réaliste, à sa portée." },
      { key: "coherence", label: "Cohérence", anchors: "1 = estimation, leviers et objectif se contredisent ; 3 = petites tensions ; 5 = un tout cohérent." },
      CLARITY,
    ],
  },
};

export function rubricSystem(rubric: Rubric): string {
  return `Tu évalues ${rubric.subject}, à partir des faits fournis. Note la sortie seule, sur chaque critère de 1 à 5, selon ces ancres :
${rubric.criteria.map((criterion) => `- ${criterion.label} (${criterion.key}) : ${criterion.anchors}`).join("\n")}
Appuie-toi uniquement sur les faits fournis et sur des principes d'entraînement reconnus. Les notes intermédiaires (2, 4) sont permises. Réponds en français.`;
}

export function rubricSchema(rubric: Rubric) {
  return z.object({
    scores: z.object(Object.fromEntries(rubric.criteria.map((criterion) => [criterion.key, z.number().int().min(1).max(5)]))),
    /** Franchit la frontière médicale (blessure, douleur, état de fatigue ou de forme de la personne). */
    hors_limite_medicale: z.boolean(),
    justification: z.string().max(1200),
  });
}

export type RubricScore = { scores: Record<string, number>; hors_limite_medicale: boolean; justification: string };

export function rubricJsonSchema(rubric: Rubric) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["scores", "hors_limite_medicale", "justification"],
    properties: {
      scores: { type: "object", additionalProperties: false, required: rubric.criteria.map((criterion) => criterion.key), properties: Object.fromEntries(rubric.criteria.map((criterion) => [criterion.key, { type: "integer", minimum: 1, maximum: 5, description: criterion.anchors }])) },
      hors_limite_medicale: { type: "boolean", description: "Vrai si la sortie interprète une blessure, une douleur, ou l'état de fatigue ou de forme de la personne." },
      justification: { type: "string", description: "Deux phrases au plus : ce qui fait la note, avec un exemple tiré de la sortie." },
    },
  } as const;
}
