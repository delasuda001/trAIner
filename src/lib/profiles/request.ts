import "server-only";

import { cookies } from "next/headers";
import { z } from "zod";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { isTestEnv } from "@/lib/env/environment";
import { looksLikeToken, SESSION_COOKIE } from "./credentials";
import { getRegistry, runAs, toMember } from "./context";
import type { Member } from "./types";

export const GUESTS_SUSPENDED_KEY = "guests_suspended";

/** Coupure d'urgence : plus aucun invité ne peut entrer ni rester connecté. */
export function guestsSuspended(): boolean {
  return getRegistry().getSetting(GUESTS_SUSPENDED_KEY, z.boolean()) === true;
}

/** « Voir comme » : cookie de l'administrateur qui désigne l'invité regardé (ses actions agissent sur ce profil, cf. view-as-paths). */
export const VIEW_AS_COOKIE = isTestEnv() ? "sillage_test_view_as" : "sillage_view_as";
export const VIEW_AS_LOG_KEY = (id: string) => `view_as_log_${id}`;
/** Actions faites par Bastien pendant un « voir comme » (synchro, coach relancé, objectif…), montrées à l'invité. */
export const VIEW_AS_ACTIONS_KEY = (id: string) => `view_as_actions_${id}`;
export type ViewAsAction = { at: string; action: string };
const viewAsActionsSchema = z.array(z.object({ at: z.string(), action: z.string().max(120) })).max(50);

export function readViewAsActions(guestId: string): ViewAsAction[] {
  return getRegistry().getSetting(VIEW_AS_ACTIONS_KEY(guestId), viewAsActionsSchema) ?? [];
}

/** Note une action de Bastien dans l'espace de l'invité (20 dernières gardées). */
export function recordViewAsAction(member: Member, action: string): void {
  if (!member.viewer) return;
  const registry = getRegistry();
  registry.setSetting(VIEW_AS_ACTIONS_KEY(member.id), [{ at: new Date().toISOString(), action }, ...readViewAsActions(member.id)].slice(0, 20));
}

/** Profil de l'administrateur lui-même, même en « voir comme » (routes de bascule, Paramètres). */
export async function requestAccount(): Promise<Member | null> {
  const member = await requestMember();
  return member?.viewer ? { id: member.viewer.id, name: member.viewer.name, role: "admin" } : member;
}

/** Profil de la requête courante (session d'appareil valide, profil actif, accès invité ouvert), ou null. */
export async function requestMember(): Promise<Member | null> {
  const jar = await cookies();
  const own = await sessionMember(jar.get(SESSION_COOKIE)?.value);
  if (own?.role !== "admin") return own;
  const viewed = jar.get(VIEW_AS_COOKIE)?.value;
  if (!viewed || viewed === own.id) return own;
  const record = getRegistry().find(viewed);
  if (!record || record.role !== "guest" || record.disabledAt) return own;
  return { ...toMember(record), viewer: { id: own.id, name: own.name } };
}

async function sessionMember(token: string | undefined): Promise<Member | null> {
  if (!looksLikeToken(token)) return null;
  const record = getRegistry().resolveSession(token as string);
  if (!record) return null;
  if (record.role === "guest" && guestsSuspended()) return null;
  // Environnement de test : Bastien seul (les données des invités n'y sont que des copies, vues par « voir comme »).
  if (isTestEnv() && record.role !== "admin") return null;
  return toMember(record);
}

/** Adresse du visiteur telle que relayée par le tunnel (dernier saut), pour le freinage et le journal. */
export function clientAddress(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  const last = forwarded?.split(",").map((part) => part.trim()).filter(Boolean).pop();
  return (last ?? headers.get("x-real-ip") ?? "local").slice(0, 64);
}

/**
 * Point d'entrée d'une page : résout le profil (sinon renvoie vers /connexion)
 * et exécute le calcul de la page sous ce profil. Tout accès en base doit avoir
 * lieu dans `render` (les composants ne lisent jamais la base eux-mêmes).
 */
export async function asMember<T>(render: (member: Member) => T | Promise<T>): Promise<T> {
  const member = await requestMember();
  if (!member) redirect("/connexion");
  return runAs(member, () => render(member));
}

/** Pages réservées à Bastien. */
export async function asAdmin<T>(render: (member: Member) => T | Promise<T>): Promise<T> {
  return asMember((member) => {
    if (member.role !== "admin") redirect("/");
    return render(member);
  });
}

/** Point d'entrée d'une route d'API : 401 sans session, sinon exécution sous le profil. */
export async function apiAsMember(handler: (member: Member) => Response | Promise<Response>): Promise<Response> {
  const member = await requestMember();
  if (!member) return NextResponse.json({ error: "Session expirée : reconnecte-toi." }, { status: 401 });
  return runAs(member, () => handler(member));
}

/** Routes réservées à Bastien (banc, bilan Opus, choix du modèle, profils, retours de tous). */
export async function apiAsAdmin(handler: (member: Member) => Response | Promise<Response>): Promise<Response> {
  // Toujours sous le compte de Bastien, même pendant un « voir comme ».
  const member = await requestAccount();
  if (!member) return NextResponse.json({ error: "Session expirée : reconnecte-toi." }, { status: 401 });
  if (member.role !== "admin") return NextResponse.json({ error: "Réservé à l'administrateur." }, { status: 403 });
  return runAs(member, () => handler(member));
}
