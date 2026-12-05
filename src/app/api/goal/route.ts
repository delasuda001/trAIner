import { NextResponse } from "next/server";
import { createAppStateRepository } from "@/lib/db/repositories/app-state-repository";
import { EMPTY_GOAL, GOAL_KEY, goalSchema } from "@/lib/goal/goal";
import { apiAsMember, recordViewAsAction } from "@/lib/profiles/request";

export const dynamic = "force-dynamic";

export function GET() {
  return apiAsMember(() => NextResponse.json(createAppStateRepository().get(GOAL_KEY, goalSchema) ?? EMPTY_GOAL));
}

/** Le formulaire envoie toujours l'objectif complet : un corps partiel (ex. `{}`) ne doit pas vider l'objectif par les valeurs par défaut. */
function isCompleteGoal(body: unknown): boolean {
  return typeof body === "object" && body !== null && Object.keys(goalSchema.shape).every((key) => key in body);
}

export async function PUT(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!isCompleteGoal(body)) return NextResponse.json({ error: "Objectif incomplet" }, { status: 400 });
  const parsed = goalSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Objectif invalide", issues: parsed.error.issues.map((issue) => issue.path.join(".")) }, { status: 400 });
  return apiAsMember((member) => {
    createAppStateRepository().set(GOAL_KEY, parsed.data);
    recordViewAsAction(member, "Objectif modifié");
    return NextResponse.json(parsed.data);
  });
}
