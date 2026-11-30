import { NextResponse } from "next/server";
import { apiAsMember, recordViewAsAction } from "@/lib/profiles/request";
import { analyzeSession } from "@/lib/server/analytics";
import { generateSessionCoach, prepareSessionCoach, readSessionCoach } from "@/lib/server/coach-service";
import { formatDate } from "@/lib/formatters";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const NOT_FOUND = { error: "Séance introuvable ou sans données détaillées." };

export async function GET(_request: Request, { params }: Params) {
  const id = decodeURIComponent((await params).id);
  return apiAsMember(() => {
    const analysis = analyzeSession(id);
    return analysis ? NextResponse.json(readSessionCoach(analysis)) : NextResponse.json(NOT_FOUND, { status: 404 });
  });
}

/**
 * Génère l'analyse (ou renvoie celle en cache si les données n'ont pas changé). Pendant un « voir comme »,
 * c'est Bastien qui la relance pour l'invité : comptée comme une préparation et notée dans son journal.
 */
export async function POST(_request: Request, { params }: Params) {
  const id = decodeURIComponent((await params).id);
  return apiAsMember(async (member) => {
    const analysis = analyzeSession(id);
    if (!analysis) return NextResponse.json(NOT_FOUND, { status: 404 });
    if (!member.viewer) return NextResponse.json(await generateSessionCoach(analysis));
    const result = await prepareSessionCoach(analysis);
    if (result.status === "ready") recordViewAsAction(member, `Analyse de la séance du ${formatDate(analysis.activity.localDate, "medium")} relancée`);
    return NextResponse.json(result);
  });
}
