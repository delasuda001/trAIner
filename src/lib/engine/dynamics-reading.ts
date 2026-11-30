import type { ActivityMetrics } from "./activity-metrics";
import { dynamicsPowerPerSpeed, type ComparisonDeltas } from "./comparable";
import { formatNumber } from "@/lib/formatters";

/**
 * Lecture en clair de la dynamique de course d'une séance : seulement les
 * écarts qui ressortent, par rapport à ses propres valeurs (début/fin de
 * l'effort, séances comparables). Jamais de norme universelle.
 */

const STEP_CM = 3;
const CADENCE_SPM = 3;
const GCT_MS = 10;
const OSCILLATION_MM = 4;
/** Équilibre gauche/droite : écart à 50 % et écart à ses propres valeurs (points) au-delà desquels on le signale. */
const BALANCE_OFF_CENTER_PT = 1.5;
const BALANCE_SHIFT_PT = 1;
/** Puissance à allure égale : écart (%) aux comparables au-delà duquel l'économie de course a bougé. */
const POWER_ECONOMY_PCT = 4;

function balanceText(value: number): string {
  return `${formatNumber(value, 1)} % à gauche`;
}

export function readDynamics(metrics: ActivityMetrics, deltas: ComparisonDeltas): string[] {
  const dynamics = metrics.dynamics;
  if (!dynamics) return [];
  const lines: string[] = [];
  const ref = deltas.dynamicsReference?.values;

  if (ref) {
    const stepDiff = dynamics.stepLengthM != null && ref.stepLengthM != null ? Math.round((dynamics.stepLengthM - ref.stepLengthM) * 100) : null;
    const cadenceDiff = dynamics.cadenceSpm != null && ref.cadenceSpm != null ? dynamics.cadenceSpm - ref.cadenceSpm : null;
    const where = dynamics.basis === "reps" ? "Sur les répétitions, " : "";
    if (stepDiff != null && Math.abs(stepDiff) >= STEP_CM && cadenceDiff != null && Math.abs(cadenceDiff) < CADENCE_SPM) {
      lines.push(`${where}pas ${Math.abs(stepDiff)} cm plus ${stepDiff < 0 ? "court" : "long"} que sur tes séances comparables, à cadence égale : c'est ${stepDiff < 0 ? "lui qui explique l'allure plus lente" : "lui qui apporte la vitesse en plus"}.`);
    } else if (cadenceDiff != null && Math.abs(cadenceDiff) >= CADENCE_SPM) {
      lines.push(`${where}cadence ${Math.abs(cadenceDiff)} pas/min plus ${cadenceDiff > 0 ? "élevée" : "basse"} que sur tes séances comparables${stepDiff != null && Math.abs(stepDiff) >= STEP_CM ? `, avec un pas ${Math.abs(stepDiff)} cm plus ${stepDiff < 0 ? "court" : "long"}` : ""}.`);
    }
    const gctDiff = dynamics.groundContactMs != null && ref.groundContactMs != null ? dynamics.groundContactMs - ref.groundContactMs : null;
    if (gctDiff != null && Math.abs(gctDiff) >= GCT_MS) lines.push(`Contact au sol ${Math.abs(gctDiff)} ms plus ${gctDiff > 0 ? "long" : "court"} que d'habitude sur ce type de séance.`);
    // Équilibre gauche/droite : seulement s'il s'écarte à la fois de 50 % et de ses propres valeurs (un fait, jamais une explication).
    const balance = dynamics.groundContactBalancePct ?? null;
    const refBalance = ref.groundContactBalancePct ?? null;
    if (balance != null && refBalance != null && Math.abs(balance - 50) >= BALANCE_OFF_CENTER_PT && Math.abs(balance - refBalance) >= BALANCE_SHIFT_PT) {
      lines.push(`Équilibre gauche/droite du contact au sol : ${balanceText(balance)}, contre ${balanceText(refBalance)} sur tes séances comparables.`);
    }
  }
  // Puissance à allure égale face aux comparables : l'économie de course (moins de watts pour la même vitesse) progresse ou recule.
  const powerPerSpeed = dynamicsPowerPerSpeed(metrics);
  const refPower = deltas.dynamicsReference?.powerPerSpeed ?? null;
  if (powerPerSpeed != null && refPower != null && refPower > 0) {
    const change = Math.round(((powerPerSpeed - refPower) / refPower) * 100);
    if (Math.abs(change) >= POWER_ECONOMY_PCT) lines.push(`Puissance : ${Math.abs(change)} % de watts ${change < 0 ? "en moins" : "en plus"} à allure égale que sur tes séances comparables (${dynamics.powerW} W) : foulée ${change < 0 ? "plus" : "moins"} économique.`);
  }

  const early = dynamics.early;
  const late = dynamics.late;
  const span = dynamics.basis === "reps" ? "de la première à la dernière répétition" : "entre les deux moitiés";
  const fatigue: string[] = [];
  if (early.groundContactMs != null && late.groundContactMs != null && late.groundContactMs - early.groundContactMs >= 8) fatigue.push(`contact au sol +${late.groundContactMs - early.groundContactMs} ms`);
  if (early.cadenceSpm != null && late.cadenceSpm != null && early.cadenceSpm - late.cadenceSpm >= CADENCE_SPM) fatigue.push(`cadence −${early.cadenceSpm - late.cadenceSpm} pas/min`);
  if (early.verticalOscillationMm != null && late.verticalOscillationMm != null && late.verticalOscillationMm - early.verticalOscillationMm >= OSCILLATION_MM) fatigue.push(`oscillation +${late.verticalOscillationMm - early.verticalOscillationMm} mm`);
  // Un seul indicateur qui bouge ne suffit pas à parler de fatigue : il en faut deux.
  const balanceEarly = early.groundContactBalancePct ?? null;
  const balanceLate = late.groundContactBalancePct ?? null;
  if (balanceEarly != null && balanceLate != null && Math.abs(balanceLate - balanceEarly) >= BALANCE_SHIFT_PT && Math.abs(balanceLate - 50) >= BALANCE_OFF_CENTER_PT) {
    fatigue.push(`équilibre gauche/droite ${formatNumber(balanceEarly, 1)} → ${formatNumber(balanceLate, 1)} % à gauche`);
  }
  if (fatigue.length >= 2) lines.push(`Foulée qui se dégrade ${span} (${fatigue.join(", ")}) : signe de fatigue en fin d'effort.`);
  else if (fatigue.length === 1) lines.push(`Légère évolution ${span} (${fatigue[0]}), sans autre signe de fatigue de foulée.`);
  else if (early.groundContactMs != null && late.groundContactMs != null) lines.push(`Foulée stable ${span}${early.cadenceSpm != null && late.cadenceSpm != null ? ` (cadence ${early.cadenceSpm} → ${late.cadenceSpm} pas/min, contact au sol ${early.groundContactMs} → ${late.groundContactMs} ms)` : ""}.`);

  return lines;
}

/**
 * Foulée face aux repères courants (jauges de couleur des montres Garmin, propres à la course à allure facile) :
 * seulement quand une valeur sort nettement de la plage habituelle des coureurs réguliers, pour qu'un coach puisse
 * dire franchement « ta cadence est basse » au lieu de ne comparer qu'au coureur lui-même. Ce n'est pas une norme
 * imposée : la cible proposée est progressive et personnelle (+5 % de cadence), jamais un chiffre universel.
 * Sorties continues faciles ou longues uniquement (la cadence monte avec la vitesse : un fractionné ne se juge pas ainsi).
 */
const LOW_CADENCE_SPM = 155;
const LONG_GCT_MS = 285;
const HIGH_VERTICAL_RATIO_PCT = 9;

export function strideAgainstReferences(metrics: ActivityMetrics): string[] {
  const dynamics = metrics.dynamics;
  if (!dynamics || dynamics.basis !== "running" || metrics.structure !== "continuous" || (metrics.family !== "easy" && metrics.family !== "long")) return [];
  // La cadence décide : à allure lente, un contact au sol long ou un ratio vertical haut seuls sont courants et ne
  // disent pas grand-chose ; ils ne viennent qu'en appui d'une cadence basse (foulée trop longue, posée devant).
  const cadence = dynamics.cadenceSpm;
  if (cadence == null || cadence >= LOW_CADENCE_SPM) return [];
  const lines = [`Cadence ${cadence} pas/min : basse face aux repères courants en endurance (160 à 180 pas/min chez la plupart des coureurs réguliers) ; foulée sans doute trop longue, posée devant le corps. Cible progressive : ${Math.round(cadence * 1.05)} pas/min (+5 %), à allure égale, en raccourcissant le pas.`];
  if (dynamics.groundContactMs != null && dynamics.groundContactMs >= LONG_GCT_MS) {
    lines.push(`Contact au sol ${dynamics.groundContactMs} ms : long face aux repères de la montre (moins de 270 ms chez la plupart des coureurs réguliers), ce qui va avec un pas trop long.`);
  }
  if (dynamics.verticalRatioPct != null && dynamics.verticalRatioPct >= HIGH_VERTICAL_RATIO_PCT) {
    lines.push(`Ratio vertical ${formatNumber(dynamics.verticalRatioPct, 1)} % : haut face aux repères de la montre (moins de 8,6 % chez la plupart des coureurs réguliers) ; une part de l'effort part en hauteur.`);
  }
  return lines;
}

/** Équilibre gauche/droite nettement décentré (au-delà de 2,5 points de 50 %) sur une sortie facile ou longue. */
const BALANCE_REFERENCE_PT = 2.5;

/**
 * Foulée face aux repères courants, ensemble : cadence (et ce qui l'accompagne), puis équilibre gauche/droite.
 * L'équilibre est un fait de foulée à suivre, jamais un signe de blessure ; la piste proposée est du renforcement.
 */
export function strideReferenceLines(metrics: ActivityMetrics): string[] {
  const lines = strideAgainstReferences(metrics);
  const dynamics = metrics.dynamics;
  const balance = dynamics?.groundContactBalancePct ?? null;
  if (balance != null && dynamics?.basis === "running" && metrics.structure === "continuous" && (metrics.family === "easy" || metrics.family === "long") && Math.abs(balance - 50) >= BALANCE_REFERENCE_PT) {
    lines.push(`Équilibre gauche/droite du contact au sol : ${balanceText(balance)}, nettement décentré (la plupart des coureurs restent entre 49 et 51 %). Un fait à suivre ; du renforcement une jambe à la fois (fentes, squats sur une jambe, montées sur pointes) aide à le rééquilibrer.`);
  }
  return lines;
}
