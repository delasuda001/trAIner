import { NextResponse } from "next/server";
import { currentCoachModel } from "@/lib/coach";
import { createAppStateRepository } from "@/lib/db/repositories/app-state-repository";
import { apiAsMember, recordViewAsAction } from "@/lib/profiles/request";
import type { Member } from "@/lib/profiles/types";
import { readRegenerateStatus, regenerateRecent, regenerateTargets, REGENERATE_STATUS_KEY, type RegenerateStatus } from "@/lib/server/regenerate-service";

export const dynamic = "force-dynamic";

/** Bastien sur son profil, ou sur celui d'un invité qu'il regarde (« voir comme ») ; jamais un invité lui-même. */
function forbidden(member: Member): Response | null {
  return member.role === "admin" || member.viewer ? null : NextResponse.json({ error: "Réservé à l'administrateur." }, { status: 403 });
}

/** Avancement de la relance des analyses du profil regardé. */
export function GET() {
  return apiAsMember((member) => forbidden(member) ?? NextResponse.json({ status: readRegenerateStatus(), pending: regenerateTargets().length + 1 }));
}

/**
 * Relance en arrière-plan les analyses récentes du profil (une à la fois) avec le modèle en place. Pendant un
 * « voir comme », sur le profil de l'invité : comptée comme une préparation et notée dans son espace.
 */
export function POST() {
  return apiAsMember((member) => {
    const refused = forbidden(member);
    if (refused) return refused;
    const current = readRegenerateStatus();
    // Une relance bloquée (serveur redémarré en cours de route) se relance après 30 min.
    if (current?.running && Date.now() - Date.parse(current.startedAt) < 30 * 60_000) return NextResponse.json({ status: current });
    const state = createAppStateRepository();
    const status: RegenerateStatus = { running: true, model: currentCoachModel(), total: regenerateTargets().length + 1, done: 0, failed: 0, startedAt: new Date().toISOString(), finishedAt: null };
    state.set(REGENERATE_STATUS_KEY, status);
    recordViewAsAction(member, "Analyses récentes et conseil du jour relancés");
    // Le contexte du profil suit la promesse : les analyses s'écrivent dans la base du profil regardé.
    void regenerateRecent({ preparation: member.viewer != null, onProgress: (done, failed, total) => state.set(REGENERATE_STATUS_KEY, { ...status, done, failed, total }) })
      .then((result) => state.set(REGENERATE_STATUS_KEY, { ...status, ...result, running: false, finishedAt: new Date().toISOString() }))
      .catch(() => state.set(REGENERATE_STATUS_KEY, { ...status, running: false, finishedAt: new Date().toISOString() }));
    return NextResponse.json({ status });
  });
}
