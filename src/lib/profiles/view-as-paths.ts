/** Pendant un « voir comme », seules ces écritures passent : sortie du mode, bascule d'environnement, session. */
const VIEW_AS_ALLOWED = ["/api/view-as", "/api/session", "/api/env"];
/**
 * Actions que Bastien peut faire pour l'invité regardé : relancer le coach (analyse d'une séance, conseil du jour).
 * Comptées comme une préparation (hors plafonds personnels de l'invité) et notées dans son espace.
 */
const VIEW_AS_ACTIONS = [/^\/api\/activities\/[^/]+\/coach$/, /^\/api\/coach\/outlook$/];

/** Écriture permise pendant un « voir comme » : chemin exact ou sous-chemin (jamais un simple préfixe), ou action listée. */
export function viewAsWriteAllowed(pathname: string): boolean {
  return VIEW_AS_ALLOWED.some((path) => pathname === path || pathname.startsWith(`${path}/`)) || VIEW_AS_ACTIONS.some((pattern) => pattern.test(pathname));
}
