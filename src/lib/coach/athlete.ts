/**
 * Les consignes du coach ont été écrites pour Bastien (1 à 2 sorties par semaine).
 * Pour un autre profil, on remplace la phrase de présentation par une phrase
 * neutre qui donne son rythme réel (sur 12 semaines). Pour Bastien, le texte
 * reste identique à l'octet près (aucune réponse en cache invalidée). Tout le monde est
 * tutoyé (choix de Bastien, 20 nov. 2026).
 */

export type AthleteForPrompt = { isAdmin: boolean; runsPerWeek12w: number | null; /** Niveau déduit des données ; « confirmé » à défaut. */ level?: "beginner" | "intermediate" | "confirmed" };

const LEVEL_WORDS = {
  beginner: "d'un coureur qui débute (moins de six mois de course, ou peu de sorties et pas encore de séance structurée)",
  intermediate: "d'un coureur régulier",
  confirmed: "d'un coureur expérimenté",
} as const;

const INTRODUCTIONS = [
  "Tu es le coach de course de Bastien, coureur expérimenté (1 à 2 sorties/semaine).",
  "Tu es le coach de course à pied de Bastien, coureur expérimenté qui court 1 à 2 fois par semaine.",
] as const;

/** Rythme en entier (1 à 12, chiffres tolérés par le contrôle des chiffres). */
export function rhythmPhrase(runsPerWeek12w: number | null): string {
  if (runsPerWeek12w == null || runsPerWeek12w <= 0) return "dont le rythme d'entraînement n'est pas encore connu";
  const rounded = Math.min(12, Math.max(1, Math.round(runsPerWeek12w)));
  return `qui court environ ${rounded} fois par semaine (moyenne des 12 dernières semaines)`;
}

export function systemPromptFor(base: string, athlete: AthleteForPrompt): string {
  if (athlete.isAdmin) return base;
  const intro = INTRODUCTIONS.find((candidate) => base.includes(candidate));
  if (!intro) throw new Error("Consigne du coach : phrase de présentation introuvable, mettre à jour coach/athlete.ts.");
  const guest = base
    .replace(intro, `Tu es le coach de course à pied ${LEVEL_WORDS[athlete.level ?? "confirmed"]} ${rhythmPhrase(athlete.runsPerWeek12w)}. Tu le tutoies.`);
  // Débutant : langage simple, un point clé, repères sans montre. Ajouté seulement pour lui (aucun autre texte ne change).
  return athlete.level === "beginner" ? `${guest}\n\n${BEGINNER_REGISTER}` : guest;
}

const BEGINNER_REGISTER = `Il débute : écris pour un coureur qui ne connaît pas le vocabulaire.
- Commence par une phrase encourageante et concrète, puis UN point clé, dit simplement.
- Peu de chiffres : l'allure, la FC et la durée qui comptent, pas la dérive, la VFC ni la charge.
- Explique ce que tu emploies : la Z2, c'est l'allure où l'on peut parler en phrases complètes ; donne ce repère sans montre quand tu demandes de ralentir.
- Une séance « au seuil » qu'il croyait facile : dis-lui simplement que c'était plus dur qu'un footing, sans jargon.`;

/** Prénom utilisé dans le fil de questions (« Question de … »). */
export function askerLabel(athlete: AthleteForPrompt): string {
  return athlete.isAdmin ? "Bastien" : "l'athlète";
}
