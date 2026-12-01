import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActivityView } from "@/components/activity/activity-view";
import { asMember } from "@/lib/profiles/request";
import { getActivityView } from "@/lib/server/analytics";
import { COACH_MODELS } from "@/lib/coach";
import { coachVersions, readSessionCoach } from "@/lib/server/coach-service";
import { fetchDetailNow } from "@/lib/server/sync-service";

export const dynamic = "force-dynamic";

export default async function ActivityPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ version?: string }> }) {
  const id = decodeURIComponent((await params).id);
  // « ?version=opus » : Bastien compare la version d'un autre modèle (lecture seule, aucun appel).
  const requested = (await searchParams).version;
  const version = requested && (COACH_MODELS as readonly string[]).includes(requested) ? requested : null;
  return asMember(async (member) => {
    // Séance ancienne d'un invité : séries chargées à la première ouverture (Garmin, jamais Claude).
    // Pas pendant un « voir comme » : regarder ne doit ni écrire dans sa base ni appeler Garmin avec sa clé.
    if (!member.viewer) await fetchDetailNow(member, id);
    const view = getActivityView(id);
    if (!view) notFound();
    const admin = member.role === "admin" && !member.viewer;
    const coach = view.analysis ? readSessionCoach(view.analysis, admin ? version : null) : null;
    const versions = view.analysis && admin ? coachVersions("session", view.analysis.activity.id) : [];
    return (
      <>
        <Link href="/" className="back"><ArrowLeft size={14} /> Tableau de bord</Link>
        <ActivityView view={view} coach={coach} versions={versions} viewing={admin ? version : null} />
      </>
    );
  });
}
