/** Pendant un « voir comme », seules ces écritures passent : sortie du mode, bascule d'environnement, session. */
const VIEW_AS_ALLOWED = ["/api/view-as", "/api/session", "/api/env"];
/**
 * Actions que Bastien peut faire pour l'invité regardé, comme sur son propre profil : synchroniser, relancer le coach
 * (analyse d'une séance, conseil du jour, analyses récentes), choisir un plan B ou C, retirer la contrainte de la semaine,
 * déclarer une sortie sans montre, modifier l'objectif. Elles agissent sur le profil de l'invité ; les appels du coach
 * sont comptés comme une préparation (hors plafonds personnels de l'invité), et chaque action est notée dans son espace.
 * Restent à l'invité seul : son ressenti, ses échanges avec le coach, ses retours, sa vue et ses visites.
 */
const VIEW_AS_ACTIONS = [
  /^\/api\/activities\/[^/]+\/coach$/,
  /^\/api\/coach\/outlook$/,
  /^\/api\/coach\/regenerate$/,
  /^\/api\/sync$/,
  /^\/api\/session-choice$/,
  /^\/api\/week-constraint$/,
  /^\/api\/declared-runs$/,
  /^\/api\/goal$/,
];

/** Écriture permise pendant un « voir comme » : chemin exact ou sous-chemin (jamais un simple préfixe), ou action listée. */
export function viewAsWriteAllowed(pathname: string): boolean {
  return VIEW_AS_ALLOWED.some((path) => pathname === path || pathname.startsWith(`${path}/`)) || VIEW_AS_ACTIONS.some((pattern) => pattern.test(pathname));
}
