import { NextResponse } from "next/server";
import { apiAsMember, recordViewAsAction } from "@/lib/profiles/request";
import { clearWeekConstraint } from "@/lib/server/week-constraint";

export const dynamic = "force-dynamic";

/** Retire la contrainte de la semaine : la proposition de séance redevient celle du plan habituel. */
export function DELETE() {
  return apiAsMember((member) => {
    clearWeekConstraint();
    recordViewAsAction(member, "Contrainte de la semaine retirée");
    return NextResponse.json({ ok: true });
  });
}
