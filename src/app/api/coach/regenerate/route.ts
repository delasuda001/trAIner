import { NextResponse } from "next/server";
import { currentCoachModel } from "@/lib/coach";
import { createAppStateRepository } from "@/lib/db/repositories/app-state-repository";
import { apiAsAdmin } from "@/lib/profiles/request";
import { readRegenerateStatus, regenerateRecent, regenerateTargets, REGENERATE_STATUS_KEY, type RegenerateStatus } from "@/lib/server/regenerate-service";

export const dynamic = "force-dynamic";

/** Avancement de la relance des analyses (Bastien). */
export function GET() {
  return apiAsAdmin(() => NextResponse.json({ status: readRegenerateStatus(), pending: regenerateTargets().length + 1 }));
}

/** Relance en arrière-plan les analyses récentes de Bastien avec le modèle choisi (une à la fois). */
export function POST() {
  return apiAsAdmin(() => {
    const current = readRegenerateStatus();
    // Une relance bloquée (serveur redémarré en cours de route) se relance après 30 min.
    if (current?.running && Date.now() - Date.parse(current.startedAt) < 30 * 60_000) return NextResponse.json({ status: current });
    const state = createAppStateRepository();
    const status: RegenerateStatus = { running: true, model: currentCoachModel(), total: regenerateTargets().length + 1, done: 0, failed: 0, startedAt: new Date().toISOString(), finishedAt: null };
    state.set(REGENERATE_STATUS_KEY, status);
    // Le contexte du profil suit la promesse : les analyses s'écrivent dans la base de Bastien.
    void regenerateRecent({ onProgress: (done, failed, total) => state.set(REGENERATE_STATUS_KEY, { ...status, done, failed, total }) })
      .then((result) => state.set(REGENERATE_STATUS_KEY, { ...status, ...result, running: false, finishedAt: new Date().toISOString() }))
      .catch(() => state.set(REGENERATE_STATUS_KEY, { ...status, running: false, finishedAt: new Date().toISOString() }));
    return NextResponse.json({ status });
  });
}
