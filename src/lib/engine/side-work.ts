import type { ActivityMetrics } from "./activity-metrics";
import { strideAgainstReferences, strideReferenceLines } from "./dynamics-reading";
import { fadeDegraded, type ComparableReference } from "./prescription";

/**
 * Pistes de travail « à côté » de la séance, déclenchées par ce que la séance montre, chacune
 * avec un dosage concret. Repères d'entraîneur courants, présentés comme des pistes (jamais une
 * prescription certaine ni un avis médical). Pur, testé ; le coach ne cite que ces pistes.
 *
 * Déclencheurs :
 * - foulée qui se dégrade en fin d'effort (au moins deux indicateurs : contact au sol +8 ms,
 *   cadence −3 pas/min, oscillation) → renforcement, gammes et lignes droites, consigne de cadence ;
 * - fin d'effort dégradée (même règle que les consignes, `fadeDegraded` : seuils, bruit GPS des
 *   répétitions courtes, comparaison aux comparables) → tenue de l'allure ;
 * - cadence basse face aux repères courants (`strideAgainstReferences`) → travail de cadence progressif (+5 %)
 *   et gammes ;
 * - et seulement dans ce cas, si le levier principal de l'objectif est la fréquence ou le volume →
 *   la tenue vient d'abord du volume (sinon le lien à l'objectif le dit déjà, sans redite ici).
 */

export type SideWork = { topic: "strength" | "drills" | "cadence" | "pacing" | "volume" | "long_run"; text: string };

export function strideFatigue(metrics: ActivityMetrics): string[] {
  const dynamics = metrics.dynamics;
  if (!dynamics) return [];
  const { early, late } = dynamics;
  const signs: string[] = [];
  if (early.groundContactMs != null && late.groundContactMs != null && late.groundContactMs - early.groundContactMs >= 8) signs.push("contact au sol");
  if (early.cadenceSpm != null && late.cadenceSpm != null && early.cadenceSpm - late.cadenceSpm >= 3) signs.push("cadence");
  if (early.verticalOscillationMm != null && late.verticalOscillationMm != null && late.verticalOscillationMm - early.verticalOscillationMm >= 5) signs.push("oscillation");
  return signs.length >= 2 ? signs : [];
}

export function sideWork(input: { metrics: ActivityMetrics; goalLever?: "frequency" | "volume" | "long_run" | "threshold" | null; reference?: ComparableReference | null }): SideWork[] {
  const { metrics } = input;
  const items: SideWork[] = [];
  const stride = strideFatigue(metrics);
  if (stride.length) {
    items.push({ topic: "strength", text: "Renforcement pour tenir la foulée en fin d'effort : 2 séances de 15 à 20 min par semaine (montées sur pointes, fentes, squats sur une jambe, gainage), pas la veille d'une séance de qualité." });
    items.push({ topic: "drills", text: "Gammes et lignes droites : après un footing par semaine, 10 min de gammes (talons-fesses, montées de genoux, foulées bondissantes) puis 6 lignes droites de 80 m, relâchées, récupération en marchant." });
    if (stride.includes("cadence")) items.push({ topic: "cadence", text: "Cadence : quand la fatigue arrive, garde le rythme des pas et raccourcis un peu la foulée plutôt que de laisser la cadence tomber." });
  }
  // Cadence basse en endurance : un travail de cadence progressif passe avant tout le reste de la foulée.
  const cadence = metrics.dynamics?.cadenceSpm ?? null;
  if (cadence != null && strideAgainstReferences(metrics).some((line) => line.startsWith("Cadence"))) {
    const target = Math.round(cadence * 1.05);
    items.unshift({ topic: "cadence", text: `Cadence : sur un footing par semaine, 4 × 3 min à ${target} pas/min (métronome ou musique à ce tempo), même allure, pas plus court ; allonge ces blocs de semaine en semaine jusqu'à ce que ce rythme devienne naturel.` });
    if (!items.some((item) => item.topic === "drills")) items.push({ topic: "drills", text: "Gammes et lignes droites : après un footing par semaine, 10 min de gammes (talons-fesses, montées de genoux, foulées bondissantes) puis 6 lignes droites de 80 m, relâchées, récupération en marchant." });
  }
  // Équilibre gauche/droite nettement décentré : renforcement une jambe à la fois (un fait de foulée, pas une blessure).
  if (strideReferenceLines(metrics).some((line) => line.startsWith("Équilibre")) && !items.some((item) => item.topic === "strength")) {
    items.push({ topic: "strength", text: "Renforcement une jambe à la fois : 2 séances de 15 min par semaine (fentes, squats sur une jambe, montées sur pointes, 3 × 10 de chaque côté), en commençant par le côté le moins chargé." });
  }
  const fading = fadeDegraded(metrics, input.reference);
  if (fading && metrics.family !== "easy") {
    items.push(metrics.work
      ? { topic: "pacing", text: "Tenue des répétitions : pars la 1re à l'allure de la dernière que tu peux tenir ; la série doit finir aussi vite qu'elle a commencé." }
      : { topic: "long_run", text: "Tenue sur la durée : une sortie longue par semaine en Z2, avec les 10 dernières minutes un peu plus vite, apprend à finir sans ralentir." });
  }
  if ((fading || stride.length) && (input.goalLever === "frequency" || input.goalLever === "volume")) items.push({ topic: "volume", text: "Cette perte en fin d'effort se travaille d'abord par le volume : plus de temps en endurance facile avant d'ajouter de l'intensité." });
  return items.slice(0, 3);
}
