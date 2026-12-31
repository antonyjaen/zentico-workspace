// Domain administration on Stalwart for workspace admins (the agent's admin_* tools). Server-only.
// Authenticates with STALWART_ADMIN_KEY: an API key on Stalwart's admin account limited to account
// management (no deletes, no server settings) plus the user-level JMAP permissions that Stalwart
// requires to grant the User role. Callers scope everything to the acting admin's own domain.
//
// Facts this relies on (checked against Stalwart 1.1):
// - x:Account ids are also the JMAP account ids of their mailboxes, readable with this key.
// - A password is set by patching credentials/<k>/secret (plain text; Stalwart hashes it). That
//   keeps the account's TOTP.
// - TOTP lives on x:AccountPassword and changing it needs the account's current password, so a
//   2FA reset replaces the whole Password credential (new temporary password, TOTP off).
// Credential secrets come back from x:Account/get: they are read here only to find the Password
// credential's key and never leave this module.
import { randomInt } from "node:crypto";
import { env } from "../env";

const CORE = "urn:ietf:params:jmap:core";
const ADMIN = "urn:stalwart:jmap";
const MAIL = "urn:ietf:params:jmap:mail";

export class AdminError extends Error {}

const key = () => process.env.STALWART_ADMIN_KEY?.trim() || null;
export const adminConfigured = () => !!key();

type Session = { apiUrl: string; accountId: string; at: number };
const g = globalThis as typeof globalThis & { __zwAdminSession?: Session; __zwAdminDomains?: { at: number; map: Map<string, string> } };
const SESSION_TTL = 10 * 60_000;

async function session(): Promise<Session> {
  const k = key();
  if (!k) throw new AdminError("Domain administration is not set up on this workspace (STALWART_ADMIN_KEY).");
  const cached = g.__zwAdminSession;
  if (cached && Date.now() - cached.at < SESSION_TTL) return cached;
  const res = await fetch(`${env.issuer}/jmap/session`, { headers: { Authorization: `Bearer ${k}` }, cache: "no-store" });
  if (!res.ok) throw new AdminError(`The mail server refused the admin key (${res.status}).`);
  const s = (await res.json()) as { apiUrl: string; primaryAccounts: Record<string, string> };
  const accountId = s.primaryAccounts[ADMIN] ?? s.primaryAccounts[MAIL];
  if (!accountId) throw new AdminError("The admin key has no account.");
  return (g.__zwAdminSession = { apiUrl: s.apiUrl, accountId, at: Date.now() });
}

type Invocation = [string, Record<string, unknown>, string];

async function jmap(using: string[], calls: Invocation[]): Promise<Record<string, Record<string, unknown>>> {
  const s = await session();
  const res = await fetch(s.apiUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ using, methodCalls: calls }),
    cache: "no-store",
  });
  if (!res.ok) throw new AdminError(`Mail server error (${res.status}).`);
  const { methodResponses } = (await res.json()) as { methodResponses: Invocation[] };
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, result, tag] of methodResponses ?? []) {
    if (name === "error") throw new AdminError(`Mail server error: ${String(result?.type ?? "unknown")}`);
    out[tag] = result;
  }
  return out;
}

const admin = async (method: string, args: Record<string, unknown>) =>
  (await jmap([CORE, ADMIN], [[method, { accountId: (await session()).accountId, ...args }, "0"]]))["0"];

type SetError = { type?: string; description?: string };
function setError(result: Record<string, unknown>, field: "notCreated" | "notUpdated", id: string): string | null {
  const e = (result[field] as Record<string, SetError> | undefined)?.[id];
  return e ? `${e.type ?? "error"}${e.description ? `: ${e.description}` : ""}` : null;
}

/* ------------------------------------------------------------------ accounts */

async function domainIds(): Promise<Map<string, string>> {
  const c = g.__zwAdminDomains;
  if (c && Date.now() - c.at < SESSION_TTL) return c.map;
  const r = await admin("x:Domain/get", { ids: null, properties: ["name"] });
  const map = new Map(((r.list as { id: string; name: string }[]) ?? []).map((d) => [d.name.toLowerCase(), d.id]));
  g.__zwAdminDomains = { at: Date.now(), map };
  return map;
}

async function domainId(domain: string): Promise<string> {
  const id = (await domainIds()).get(domain.toLowerCase());
  if (!id) throw new AdminError(`The domain ${domain} is not on this mail server.`);
  return id;
}

export type AdminAccount = {
  id: string;
  email: string;
  name: string;
  /** "User" for people; anything else (Admin, …) is never changed by these tools. */
  role: string;
  createdAt: string | null;
  usedBytes: number;
  aliases: string[];
};

const ACCOUNT_PROPS = ["name", "domainId", "emailAddress", "description", "createdAt", "usedDiskQuota", "aliases", "roles"];

function toAccount(a: Record<string, unknown>): AdminAccount {
  const roles = a.roles as { "@type"?: string } | undefined;
  const aliases = a.aliases && typeof a.aliases === "object" ? Object.values(a.aliases as Record<string, unknown>) : [];
  return {
    id: String(a.id),
    email: String(a.emailAddress ?? ""),
    name: typeof a.description === "string" ? a.description : String(a.name ?? ""),
    role: roles?.["@type"] ?? "User",
    createdAt: typeof a.createdAt === "string" ? a.createdAt : null,
    usedBytes: Number(a.usedDiskQuota ?? 0),
    aliases: aliases
      .map((x) => (typeof x === "string" ? x : typeof (x as { emailAddress?: unknown })?.emailAddress === "string" ? (x as { emailAddress: string }).emailAddress : ""))
      .filter(Boolean),
  };
}

/** The people (x:Account type User) of one domain, by email. */
export async function listAccounts(domain: string): Promise<AdminAccount[]> {
  const dom = await domainId(domain);
  const r = await admin("x:Account/get", { ids: null, properties: [...ACCOUNT_PROPS, "@type"] });
  return ((r.list as Record<string, unknown>[]) ?? [])
    .filter((a) => a.domainId === dom && a["@type"] === "User")
    .map(toAccount)
    .sort((a, b) => a.email.localeCompare(b.email));
}

/** The account with this address in the domain (aliases count), or an AdminError. */
export async function findAccount(domain: string, email: string): Promise<AdminAccount> {
  const want = email.trim().toLowerCase();
  if (!want.endsWith(`@${domain.toLowerCase()}`)) throw new AdminError(`You can only manage accounts of ${domain}.`);
  const hit = (await listAccounts(domain)).find((a) => a.email.toLowerCase() === want || a.aliases.some((x) => x.toLowerCase() === want));
  if (!hit) throw new AdminError(`No account ${email} in ${domain}.`);
  return hit;
}

/** Whether TOTP is on for the account (x:AccountPassword of that account). */
export async function otpOn(accountId: string): Promise<boolean> {
  const r = (await jmap([CORE, ADMIN], [["x:AccountPassword/get", { accountId, ids: ["singleton"], properties: ["otpAuth"] }, "0"]]))["0"];
  const otp = ((r.list as { otpAuth?: { otpUrl?: unknown } }[]) ?? [])[0]?.otpAuth;
  return typeof otp?.otpUrl === "string" && otp.otpUrl.length > 0;
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
/** A temporary password: 18 characters from an unambiguous alphabet (~105 bits), grouped for reading. */
export function temporaryPassword(): string {
  const chars = Array.from({ length: 18 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return [0, 6, 12].map((i) => chars.slice(i, i + 6).join("")).join("-");
}

const LOCAL = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

export async function createAccount(domain: string, localPart: string, name: string): Promise<{ account: AdminAccount; password: string }> {
  const local = localPart.trim().toLowerCase();
  if (!LOCAL.test(local) || local.includes("..")) throw new AdminError("Use a simple address: letters, digits, dots, dashes or underscores.");
  const existing = await listAccounts(domain);
  if (existing.some((a) => a.email.toLowerCase() === `${local}@${domain}` || a.aliases.includes(`${local}@${domain}`)))
    throw new AdminError(`${local}@${domain} already exists.`);
  const password = temporaryPassword();
  const r = await admin("x:Account/set", {
    create: {
      n: {
        "@type": "User",
        name: local,
        domainId: await domainId(domain),
        description: name.trim().slice(0, 120) || local,
        roles: { "@type": "User" },
        credentials: { "0": { "@type": "Password", secret: password } },
      },
    },
  });
  const id = (r.created as Record<string, { id?: string }> | undefined)?.n?.id;
  if (!id) throw new AdminError(`The mail server did not create the account (${setError(r, "notCreated", "n") ?? "unknown"}).`);
  const account = (await listAccounts(domain)).find((a) => a.id === String(id));
  if (!account) throw new AdminError("The account was created but could not be read back.");
  return { account, password };
}

/** Key of the account's Password credential (secrets are not kept). */
async function passwordCredential(accountId: string): Promise<string> {
  const r = await admin("x:Account/get", { ids: [accountId], properties: ["credentials"] });
  const creds = ((r.list as { credentials?: Record<string, { "@type"?: string }> }[]) ?? [])[0]?.credentials ?? {};
  const k = Object.keys(creds).find((x) => creds[x]?.["@type"] === "Password");
  if (k == null) throw new AdminError("This account has no password to change.");
  return k;
}

async function updateAccount(accountId: string, patch: Record<string, unknown>) {
  const r = await admin("x:Account/set", { update: { [accountId]: patch } });
  const updated = r.updated as Record<string, unknown> | undefined;
  if (!updated || !(accountId in updated)) throw new AdminError(`The mail server refused the change (${setError(r, "notUpdated", accountId) ?? "unknown"}).`);
}

function assertPerson(a: AdminAccount) {
  if (a.role !== "User") throw new AdminError(`${a.email} is an administrator account; change it in the mail server's admin panel.`);
}

/** New temporary password; the account keeps its 2FA. */
export async function resetPassword(a: AdminAccount): Promise<string> {
  assertPerson(a);
  const password = temporaryPassword();
  await updateAccount(a.id, { [`credentials/${await passwordCredential(a.id)}/secret`]: password });
  return password;
}

/** Turns 2FA off by replacing the Password credential, which also sets a new temporary password. */
export async function resetTwoFactor(a: AdminAccount): Promise<string> {
  assertPerson(a);
  const password = temporaryPassword();
  await updateAccount(a.id, { [`credentials/${await passwordCredential(a.id)}`]: { "@type": "Password", secret: password } });
  return password;
}

/* ---------------------------------------------------------------------- mail */

export type OtherMail = {
  threadId: string;
  emailId: string;
  from: string;
  subject: string;
  preview: string;
  receivedAt: string;
};

const addrs = (v: unknown) =>
  (Array.isArray(v) ? v : [])
    .map((x: { name?: string; email?: string }) => (x?.name ? `${x.name} <${x.email ?? ""}>` : (x?.email ?? "")))
    .filter(Boolean)
    .join(", ");

export async function searchMailOf(a: AdminAccount, o: { text?: string; from?: string; after?: string; limit: number }): Promise<{ total: number; mail: OtherMail[] }> {
  const conds: Record<string, unknown>[] = [];
  if (o.text) conds.push({ text: o.text });
  if (o.from) conds.push({ from: o.from });
  if (o.after) conds.push({ after: o.after });
  const filter = conds.length === 0 ? undefined : conds.length === 1 ? conds[0] : { operator: "AND", conditions: conds };
  const r = await jmap(
    [CORE, MAIL],
    [
      ["Email/query", { accountId: a.id, filter, sort: [{ property: "receivedAt", isAscending: false }], limit: o.limit, calculateTotal: true, collapseThreads: true }, "q"],
      ["Email/get", { accountId: a.id, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["threadId", "from", "subject", "preview", "receivedAt"] }, "g"],
    ],
  );
  const list = (r.g.list as Record<string, unknown>[]) ?? [];
  return {
    total: Number(r.q.total ?? list.length),
    mail: list.map((e) => ({
      threadId: String(e.threadId),
      emailId: String(e.id),
      from: addrs(e.from),
      subject: String(e.subject ?? ""),
      preview: String(e.preview ?? "").slice(0, 200),
      receivedAt: String(e.receivedAt ?? ""),
    })),
  };
}

const THREAD_MAX = 20;
const BODY_MAX = 6000;

export async function readThreadOf(a: AdminAccount, threadId: string) {
  const r = await jmap(
    [CORE, MAIL],
    [
      ["Thread/get", { accountId: a.id, ids: [threadId] }, "t"],
      [
        "Email/get",
        {
          accountId: a.id,
          "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" },
          properties: ["from", "to", "cc", "subject", "receivedAt", "textBody", "bodyValues", "attachments"],
          fetchTextBodyValues: true,
          maxBodyValueBytes: BODY_MAX,
        },
        "g",
      ],
    ],
  );
  const list = ((r.g.list as Record<string, unknown>[]) ?? []).slice(-THREAD_MAX);
  if (!list.length) throw new AdminError("Conversation not found in that mailbox.");
  return list.map((e) => {
    const values = (e.bodyValues ?? {}) as Record<string, { value?: string }>;
    const parts = (e.textBody as { partId?: string }[]) ?? [];
    return {
      from: addrs(e.from),
      to: addrs(e.to),
      cc: addrs(e.cc) || undefined,
      subject: String(e.subject ?? ""),
      receivedAt: String(e.receivedAt ?? ""),
      text: parts.map((p) => values[p.partId ?? ""]?.value ?? "").join("\n").slice(0, BODY_MAX),
      attachments: ((e.attachments as { name?: string }[]) ?? []).map((x) => x.name ?? "attachment"),
    };
  });
}
