import { NextResponse } from "next/server";
import { apiAsMember, recordViewAsAction } from "@/lib/profiles/request";
import { getDashboard } from "@/lib/server/analytics";
import { generateOutlookCoach, prepareOutlookCoach } from "@/lib/server/coach-service";

export const dynamic = "force-dynamic";

/** Pendant un « voir comme », Bastien relance le conseil du jour de l'invité : compté comme une préparation, noté. */
export function POST() {
  return apiAsMember(async (member) => {
    if (!member.viewer) return NextResponse.json(await generateOutlookCoach(getDashboard()));
    const result = await prepareOutlookCoach(getDashboard());
    if (result.status === "ready") recordViewAsAction(member, "Conseil du jour relancé");
    return NextResponse.json(result);
  });
}
