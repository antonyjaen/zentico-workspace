// Which email domain ("tenant") an admin is working on in Settings → Administration. Workspace
// admins (WORKSPACE_ADMINS) run the mail server, so they can manage every domain on it; the one
// shown comes from the page URL (?d=), else the last one picked (cookie), else their own.
// Server-only.
import { cookies } from "next/headers";
import { isAdmin } from "../security/store";
import { adminConfigured, listDomainNames } from "./stalwart";

export const ADMIN_DOMAIN_COOKIE = "zw_admin_domain";

export const domainOfEmail = (email: string) => email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();

/** The domains this person can administer: their own first, then the rest of the server's. */
export async function manageableDomains(email: string): Promise<string[]> {
  if (!isAdmin(email)) return [];
  const own = domainOfEmail(email);
  let all: string[] = [];
  if (adminConfigured()) {
    try {
      all = await listDomainNames();
    } catch (e) {
      console.error("[admin] listing domains failed:", e instanceof Error ? e.message : e);
    }
  }
  return [own, ...all.filter((d) => d !== own)];
}

/**
 * The domain to work on: `requested` when given (it must be manageable, else null), otherwise the
 * remembered one when still manageable, otherwise their own. Null when they aren't an admin.
 */
export async function resolveAdminDomain(email: string, requested?: string | null): Promise<string | null> {
  const all = await manageableDomains(email);
  if (!all.length) return null;
  if (requested != null) {
    const want = requested.trim().toLowerCase();
    return all.includes(want) ? want : null;
  }
  const remembered = (await cookies()).get(ADMIN_DOMAIN_COOKIE)?.value?.toLowerCase() ?? "";
  return all.includes(remembered) ? remembered : all[0];
}
