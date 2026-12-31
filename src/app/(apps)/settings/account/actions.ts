"use server";

// Settings → My account: the person's own name, mail server language and time zone.
import { revalidatePath } from "next/cache";
import { AdminError, type AdminErrorCode, updateOwnProfile } from "@/lib/admin/stalwart";
import { getSession } from "@/lib/auth";
import { SERVER_LOCALES } from "./locales";

export type ProfileResult = { ok: true } | { ok: false; error: AdminErrorCode | "signed_out" };

export async function updateProfileAction(input: { name?: unknown; locale?: unknown; timeZone?: unknown }): Promise<ProfileResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "signed_out" };
  const patch: { name?: string; locale?: string; timeZone?: string | null } = {};
  if (input.name !== undefined) {
    if (typeof input.name !== "string") return { ok: false, error: "invalid" };
    patch.name = input.name.slice(0, 120);
  }
  if (input.locale !== undefined) {
    if (typeof input.locale !== "string" || !(SERVER_LOCALES as readonly string[]).includes(input.locale)) return { ok: false, error: "invalid" };
    patch.locale = input.locale;
  }
  if (input.timeZone !== undefined) {
    const tz = input.timeZone;
    if (tz !== null && (typeof tz !== "string" || !Intl.supportedValuesOf("timeZone").includes(tz))) return { ok: false, error: "invalid" };
    patch.timeZone = tz;
  }
  try {
    await updateOwnProfile(session.email, patch);
    revalidatePath("/settings/account");
    return { ok: true };
  } catch (e) {
    if (!(e instanceof AdminError)) console.error("[account] profile update failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: e instanceof AdminError ? e.code : "failed" };
  }
}
