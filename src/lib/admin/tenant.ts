// Which email domain ("tenant") an admin is working on in Settings → Administration. Workspace
// admins (WORKSPACE_ADMINS) run the mail server, so they can manage every domain on it. Like
// switching teams: the domain shown is the page's ?d=, else the domain of the account active in
// the account switcher. Admin rights come from any account signed in on this browser, so an admin
// who switches to another domain's mailbox still administers (changes are audited as the admin).
// Server-only.
import { getSession, usableSlotSessions } from "../auth";
import { isAdmin } from "../security/store";
import { adminConfigured, listDomainNames } from "./stalwart";

export const domainOfEmail = (email: string) => email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();

/** The admin acting (the active account when it is one, else another signed-in one) and the active account's email. */
export async function adminIdentity(): Promise<{ admin: string; active: string } | null> {
  const session = await getSession();
  if (!session) return null;
  const active = session.email.toLowerCase();
  if (isAdmin(active)) return { admin: active, active };
  const other = (await usableSlotSessions()).find((s) => isAdmin(s.session.email));
  return other ? { admin: other.session.email.toLowerCase(), active } : null;
}

/** The domains this admin can administer: their own first, then the rest of the server's. */
export async function manageableDomains(adminEmail: string): Promise<string[]> {
  if (!isAdmin(adminEmail)) return [];
  const own = domainOfEmail(adminEmail);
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
 * active account's domain when manageable, otherwise the admin's own.
 */
export async function resolveAdminDomain(id: { admin: string; active: string }, requested?: string | null): Promise<string | null> {
  const all = await manageableDomains(id.admin);
  if (!all.length) return null;
  if (requested != null) {
    const want = requested.trim().toLowerCase();
    return all.includes(want) ? want : null;
  }
  const activeDomain = domainOfEmail(id.active);
  return all.includes(activeDomain) ? activeDomain : all[0];
}
