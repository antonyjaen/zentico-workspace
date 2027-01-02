// Domain administration on Stalwart for workspace admins (Settings → Administration and the agent's
// admin_* tools). Server-only. Authenticates with STALWART_ADMIN_KEY: an API key on Stalwart's admin
// account limited to accounts, groups, mailing lists and domain reads (no server settings), plus the
// user-level JMAP permissions Stalwart requires to grant the User role. Operations the key lacks
// permission for fail with an AdminError. Callers scope everything to the acting admin's own domain.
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

export type AdminErrorCode = "invalid_address" | "in_use" | "admin_account" | "not_found" | "no_permission" | "invalid" | "failed";

/** A refusal worth showing: `message` (English) for the agent, `code` for the UI's own wording. */
export class AdminError extends Error {
  constructor(
    message: string,
    readonly code: AdminErrorCode = "failed",
  ) {
    super(message);
  }
}

const key = () => process.env.STALWART_ADMIN_KEY?.trim() || null;
export const adminConfigured = () => !!key();

type Session = { apiUrl: string; accountId: string; at: number };
const g = globalThis as typeof globalThis & { __zwAdminSession?: Session; __zwAdminDomains?: { at: number; byName: Map<string, string>; byId: Map<string, string> } };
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
    if (name === "error") {
      const type = String(result?.type ?? "unknown");
      throw new AdminError(`Mail server error: ${type}`, type === "forbidden" ? "no_permission" : "failed");
    }
    out[tag] = result;
  }
  return out;
}

const admin = async (method: string, args: Record<string, unknown>) =>
  (await jmap([CORE, ADMIN], [[method, { accountId: (await session()).accountId, ...args }, "0"]]))["0"];

type SetError = { type?: string; description?: string };
const codeOf = (detail: string | null): AdminErrorCode => (detail?.startsWith("forbidden") ? "no_permission" : "failed");
const updatedOk = (result: Record<string, unknown>, id: string) => id in ((result.updated as Record<string, unknown> | null | undefined) ?? {});

function setError(result: Record<string, unknown>, field: "notCreated" | "notUpdated", id: string): string | null {
  const e = (result[field] as Record<string, SetError> | undefined)?.[id];
  return e ? `${e.type ?? "error"}${e.description ? `: ${e.description}` : ""}` : null;
}

/* ------------------------------------------------------------------ domains */

type DomainRow = { id: string; name: string };

async function domains(): Promise<{ byName: Map<string, string>; byId: Map<string, string> }> {
  const c = g.__zwAdminDomains;
  if (c && Date.now() - c.at < SESSION_TTL) return c;
  const r = await admin("x:Domain/get", { ids: null, properties: ["name"] });
  const rows = (r.list as DomainRow[]) ?? [];
  const out = {
    at: Date.now(),
    byName: new Map(rows.map((d) => [d.name.toLowerCase(), d.id])),
    byId: new Map(rows.map((d) => [d.id, d.name.toLowerCase()])),
  };
  g.__zwAdminDomains = out;
  return out;
}

const DOMAIN_NAME = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Adds an email domain to the mail server (the key needs sysDomainCreate). DKIM keys are made by
 * the server; the DNS records to publish come with getDomain once it exists.
 */
export async function createDomain(nameIn: string): Promise<string> {
  const name = nameIn.trim().toLowerCase().replace(/\.$/, "");
  if (!DOMAIN_NAME.test(name)) throw new AdminError("That isn't a valid domain name (like example.com).", "invalid");
  if ((await domains()).byName.has(name)) throw new AdminError(`${name} is already on this mail server.`, "in_use");
  const r = await admin("x:Domain/set", { create: { n: { name, enable: true } } });
  createdId(r);
  g.__zwAdminDomains = undefined;
  return name;
}

/** Every domain on the mail server, by name. */
export async function listDomainNames(): Promise<string[]> {
  return [...(await domains()).byName.keys()].sort();
}

async function domainId(domain: string): Promise<string> {
  const id = (await domains()).byName.get(domain.toLowerCase());
  if (!id) throw new AdminError(`The domain ${domain} is not on this mail server.`, "not_found");
  return id;
}

/* ------------------------------------------------------------------ accounts */

export type AdminAccount = {
  id: string;
  email: string;
  name: string;
  /** "User" for people; anything else (Admin, …) is never changed by these tools. */
  role: string;
  createdAt: string | null;
  usedBytes: number;
  /** Storage limit in bytes, or null for the server default. */
  quotaBytes: number | null;
  aliases: string[];
  /** Sign-in blocked (the `authenticate` permission is disabled); mail still arrives. */
  suspended: boolean;
  /** Ids of the groups (shared mailboxes) the account belongs to. */
  groupIds: string[];
};

export type AdminGroup = { id: string; email: string; name: string; usedBytes: number; aliases: string[]; members: string[] };

const ACCOUNT_PROPS = ["@type", "name", "domainId", "emailAddress", "description", "createdAt", "usedDiskQuota", "aliases", "roles", "quotas", "permissions", "memberGroupIds"];

type Raw = Record<string, unknown>;
const keysOf = (v: unknown) => (v && typeof v === "object" ? Object.keys(v as Record<string, unknown>).filter((k) => (v as Record<string, unknown>)[k]) : []);

/** Aliases are {name, domainId} entries (no address): rebuilt as name@domain. */
function aliasEmails(v: unknown, byId: Map<string, string>): string[] {
  if (!v || typeof v !== "object") return [];
  return Object.values(v as Record<string, { name?: unknown; domainId?: unknown; enable?: unknown }>)
    .filter((x) => x && typeof x.name === "string" && x.enable !== false)
    .map((x) => `${String(x.name).toLowerCase()}@${byId.get(String(x.domainId)) ?? "?"}`);
}

function isSuspended(p: unknown): boolean {
  const perms = p as { "@type"?: string; disabledPermissions?: Record<string, boolean> } | undefined;
  return !!perms && perms["@type"] !== "Inherit" && perms.disabledPermissions?.authenticate === true;
}

function toAccount(a: Raw, byId: Map<string, string>): AdminAccount {
  const roles = a.roles as { "@type"?: string } | undefined;
  const quota = (a.quotas as Record<string, unknown> | undefined)?.maxDiskQuota;
  return {
    id: String(a.id),
    email: String(a.emailAddress ?? ""),
    name: typeof a.description === "string" ? a.description : String(a.name ?? ""),
    role: roles?.["@type"] ?? "User",
    createdAt: typeof a.createdAt === "string" ? a.createdAt : null,
    usedBytes: Number(a.usedDiskQuota ?? 0),
    quotaBytes: typeof quota === "number" && quota > 0 ? quota : null,
    aliases: aliasEmails(a.aliases, byId),
    suspended: isSuspended(a.permissions),
    groupIds: keysOf(a.memberGroupIds),
  };
}

/** Every account (users and groups) of one domain, raw. */
async function rawAccounts(domain: string): Promise<{ list: Raw[]; byId: Map<string, string> }> {
  const dom = await domainId(domain);
  const { byId } = await domains();
  const r = await admin("x:Account/get", { ids: null, properties: ACCOUNT_PROPS });
  return { list: ((r.list as Raw[]) ?? []).filter((a) => a.domainId === dom), byId };
}

/** The people (x:Account type User) of one domain, by email. */
export async function listAccounts(domain: string): Promise<AdminAccount[]> {
  const { list, byId } = await rawAccounts(domain);
  return list
    .filter((a) => a["@type"] === "User")
    .map((a) => toAccount(a, byId))
    .sort((a, b) => a.email.localeCompare(b.email));
}

/** The groups (shared mailboxes) of one domain, with the addresses of their members. */
export async function listGroups(domain: string): Promise<AdminGroup[]> {
  const { list, byId } = await rawAccounts(domain);
  const users = list.filter((a) => a["@type"] === "User").map((a) => toAccount(a, byId));
  return list
    .filter((a) => a["@type"] === "Group")
    .map((a) => ({
      id: String(a.id),
      email: String(a.emailAddress ?? ""),
      name: typeof a.description === "string" ? a.description : String(a.name ?? ""),
      usedBytes: Number(a.usedDiskQuota ?? 0),
      aliases: aliasEmails(a.aliases, byId),
      members: users.filter((u) => u.groupIds.includes(String(a.id))).map((u) => u.email),
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

/** The account with this address in the domain (aliases count), or an AdminError. */
export async function findAccount(domain: string, email: string): Promise<AdminAccount> {
  const want = email.trim().toLowerCase();
  if (!want.endsWith(`@${domain.toLowerCase()}`)) throw new AdminError(`You can only manage accounts of ${domain}.`, "invalid_address");
  const hit = (await listAccounts(domain)).find((a) => a.email.toLowerCase() === want || a.aliases.includes(want));
  if (!hit) throw new AdminError(`No account ${email} in ${domain}.`, "not_found");
  return hit;
}

export async function findGroup(domain: string, id: string): Promise<AdminGroup> {
  const hit = (await listGroups(domain)).find((x) => x.id === id);
  if (!hit) throw new AdminError(`No such group in ${domain}.`, "not_found");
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

function localPart(v: string): string {
  const local = v.trim().toLowerCase();
  if (!LOCAL.test(local) || local.includes("..")) throw new AdminError("Use a simple address: letters, digits, dots, dashes or underscores.", "invalid_address");
  return local;
}

/** Every address in use in the domain: accounts, groups, lists and all their aliases. */
async function takenAddresses(domain: string): Promise<Set<string>> {
  const { list, byId } = await rawAccounts(domain);
  const taken = new Set<string>();
  for (const a of list) {
    taken.add(String(a.emailAddress ?? "").toLowerCase());
    for (const x of aliasEmails(a.aliases, byId)) taken.add(x);
  }
  for (const l of await listMailingLists(domain).catch(() => [])) {
    taken.add(l.email.toLowerCase());
    for (const x of l.aliases) taken.add(x);
  }
  return taken;
}

async function assertFree(domain: string, local: string) {
  if ((await takenAddresses(domain)).has(`${local}@${domain}`)) throw new AdminError(`${local}@${domain} is already in use.`, "in_use");
}

function createdId(r: Raw): string {
  const id = (r.created as Record<string, { id?: string }> | undefined)?.n?.id;
  const detail = setError(r, "notCreated", "n");
  if (!id) throw new AdminError(`The mail server did not create it (${detail ?? "unknown"}).`, codeOf(detail));
  return String(id);
}

export async function createAccount(domain: string, localPartIn: string, name: string): Promise<{ account: AdminAccount; password: string }> {
  const local = localPart(localPartIn);
  await assertFree(domain, local);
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
  const id = createdId(r);
  const account = (await listAccounts(domain)).find((a) => a.id === id);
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
  if (!updatedOk(r, accountId)) {
    const detail = setError(r, "notUpdated", accountId);
    throw new AdminError(`The mail server refused the change (${detail ?? "unknown"}).`, codeOf(detail));
  }
}

function assertPerson(a: AdminAccount) {
  if (a.role !== "User") throw new AdminError(`${a.email} is an administrator account; change it in the mail server's admin panel.`, "admin_account");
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

export async function renameAccount(a: AdminAccount, name: string): Promise<void> {
  const v = name.trim().slice(0, 120);
  if (!v) throw new AdminError("Write a name.", "invalid");
  await updateAccount(a.id, { description: v });
}

/** Storage limit in bytes; null = the server default. */
export async function setQuota(a: AdminAccount, bytes: number | null): Promise<void> {
  assertPerson(a);
  await updateAccount(a.id, { "quotas/maxDiskQuota": bytes && bytes > 0 ? bytes : null });
}

/** Blocks or allows signing in (all credentials); the mailbox keeps receiving mail. */
export async function setSuspended(a: AdminAccount, suspended: boolean): Promise<void> {
  assertPerson(a);
  await updateAccount(a.id, {
    permissions: suspended ? { "@type": "Merge", enabledPermissions: {}, disabledPermissions: { authenticate: true } } : { "@type": "Inherit" },
  });
}

/** Replaces the aliases (addresses of the same domain) of an account or group. */
async function writeAliases(domain: string, id: string, current: string[], next: string[]): Promise<void> {
  const dom = await domainId(domain);
  const want = [...new Set(next.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  const taken = await takenAddresses(domain);
  const entries: Record<string, unknown> = {};
  want.forEach((addr, i) => {
    const [local, d] = addr.split("@");
    if (d !== domain.toLowerCase()) throw new AdminError(`Aliases must be addresses of ${domain}.`, "invalid_address");
    if (!current.includes(addr) && taken.has(addr)) throw new AdminError(`${addr} is already in use.`, "in_use");
    entries[String(i)] = { name: localPart(local), domainId: dom, enable: true };
  });
  await updateAccount(id, { aliases: entries });
}

export async function setAccountAliases(domain: string, a: AdminAccount, aliases: string[]): Promise<void> {
  assertPerson(a);
  await writeAliases(domain, a.id, a.aliases, aliases);
}

/* -------------------------------------------------------------------- groups */

export async function createGroup(domain: string, localPartIn: string, name: string): Promise<AdminGroup> {
  const local = localPart(localPartIn);
  await assertFree(domain, local);
  const r = await admin("x:Account/set", {
    create: { n: { "@type": "Group", name: local, domainId: await domainId(domain), description: name.trim().slice(0, 120) || local, roles: { "@type": "Default" } } },
  });
  return findGroup(domain, createdId(r));
}

export async function renameGroup(gr: AdminGroup, name: string): Promise<void> {
  const v = name.trim().slice(0, 120);
  if (!v) throw new AdminError("Write a name.", "invalid");
  await updateAccount(gr.id, { description: v });
}

export async function setGroupAliases(domain: string, gr: AdminGroup, aliases: string[]): Promise<void> {
  await writeAliases(domain, gr.id, gr.aliases, aliases);
}

/** Adds or removes a person (an account of the same domain) as a member of a group. */
export async function setGroupMember(domain: string, gr: AdminGroup, email: string, member: boolean): Promise<void> {
  const a = await findAccount(domain, email);
  await updateAccount(a.id, { [`memberGroupIds/${gr.id}`]: member ? true : null });
}

/* ------------------------------------------------------------ deleting accounts */

/** Deletes an account or group and its mail for good (the key needs sysAccountDestroy). */
export async function destroyAccount(id: string): Promise<void> {
  const r = await admin("x:Account/set", { destroy: [id] });
  const destroyed = (r.destroyed as string[] | undefined) ?? [];
  if (!destroyed.includes(id)) {
    const e = (r.notDestroyed as Record<string, SetError> | undefined)?.[id];
    throw new AdminError(`The mail server did not delete it (${e?.type ?? "unknown"}${e?.description ? `: ${e.description}` : ""}).`, e?.type === "forbidden" ? "no_permission" : "failed");
  }
}

/* ------------------------------------------------------------- mailing lists */

export type MailingList = { id: string; email: string; name: string; aliases: string[]; recipients: string[] };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The mailing lists of one domain (the key needs sysMailingList*). */
export async function listMailingLists(domain: string): Promise<MailingList[]> {
  const dom = await domainId(domain);
  const { byId } = await domains();
  const r = await admin("x:MailingList/get", { ids: null });
  return ((r.list as Raw[]) ?? [])
    .filter((l) => l.domainId === dom)
    .map((l) => ({
      id: String(l.id),
      email: String(l.emailAddress ?? ""),
      name: typeof l.description === "string" ? l.description : String(l.name ?? ""),
      aliases: aliasEmails(l.aliases, byId),
      recipients: keysOf(l.recipients).sort(),
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

export async function findMailingList(domain: string, id: string): Promise<MailingList> {
  const hit = (await listMailingLists(domain)).find((x) => x.id === id);
  if (!hit) throw new AdminError(`No such list in ${domain}.`, "not_found");
  return hit;
}

function recipientSet(list: string[]): Record<string, true> {
  const out: Record<string, true> = {};
  for (const x of list.map((v) => v.trim().toLowerCase()).filter(Boolean)) {
    if (!EMAIL.test(x)) throw new AdminError(`${x} is not an email address.`, "invalid_address");
    out[x] = true;
  }
  return out;
}

export async function createMailingList(domain: string, localPartIn: string, name: string, recipients: string[]): Promise<MailingList> {
  const local = localPart(localPartIn);
  await assertFree(domain, local);
  const r = await admin("x:MailingList/set", {
    create: { n: { name: local, domainId: await domainId(domain), description: name.trim().slice(0, 120) || local, recipients: recipientSet(recipients) } },
  });
  return findMailingList(domain, createdId(r));
}

export async function updateMailingList(list: MailingList, patch: { name?: string; recipients?: string[] }): Promise<void> {
  const p: Record<string, unknown> = {};
  if (patch.name !== undefined) p.description = patch.name.trim().slice(0, 120) || null;
  if (patch.recipients !== undefined) p.recipients = recipientSet(patch.recipients);
  const r = await admin("x:MailingList/set", { update: { [list.id]: p } });
  if (!updatedOk(r, list.id)) {
    const detail = setError(r, "notUpdated", list.id);
    throw new AdminError(`The mail server refused the change (${detail ?? "unknown"}).`, codeOf(detail));
  }
}

export async function destroyMailingList(list: MailingList): Promise<void> {
  const r = await admin("x:MailingList/set", { destroy: [list.id] });
  if (!((r.destroyed as string[] | undefined) ?? []).includes(list.id)) {
    const e = (r.notDestroyed as Record<string, SetError> | undefined)?.[list.id];
    throw new AdminError(`The mail server did not delete the list (${e?.type ?? "unknown"}).`, e?.type === "forbidden" ? "no_permission" : "failed");
  }
}

/* -------------------------------------------------------------------- domain */

export type DnsRecord = { name: string; type: string; value: string };
export type DomainInfo = { name: string; catchAll: string | null; subAddressing: boolean; records: DnsRecord[] };

/** Parses Stalwart's zone file (one record per line, or a parenthesised multi-line TXT). */
export function parseZone(zone: string): DnsRecord[] {
  const out: DnsRecord[] = [];
  const text = zone.replace(/\(\s*([\s\S]*?)\s*\)/g, (_, inner: string) => inner.replace(/\s*\n\s*/g, " "));
  for (const line of text.split("\n")) {
    const m = /^(\S+)\s+IN\s+(\S+)\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    let value = m[3].trim();
    if (m[2] === "TXT") value = [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]).join("");
    out.push({ name: m[1].replace(/\.$/, ""), type: m[2], value: value.replace(/\.$/, "") });
  }
  return out;
}

export async function getDomain(domain: string): Promise<DomainInfo> {
  const r = await admin("x:Domain/get", { ids: [await domainId(domain)], properties: ["name", "catchAllAddress", "subAddressing", "dnsZoneFile"] });
  const d = ((r.list as Raw[]) ?? [])[0];
  if (!d) throw new AdminError(`The domain ${domain} is not on this mail server.`);
  return {
    name: String(d.name),
    catchAll: typeof d.catchAllAddress === "string" ? d.catchAllAddress : null,
    subAddressing: (d.subAddressing as { "@type"?: string } | undefined)?.["@type"] !== "Disabled",
    records: parseZone(String(d.dnsZoneFile ?? "")),
  };
}

/** Catch-all address for unknown recipients (an address of the domain), or null to bounce them. */
export async function setCatchAll(domain: string, address: string | null): Promise<void> {
  const v = address?.trim().toLowerCase() || null;
  if (v && !v.endsWith(`@${domain.toLowerCase()}`)) throw new AdminError(`The catch-all must be an address of ${domain}.`, "invalid_address");
  const id = await domainId(domain);
  const r = await admin("x:Domain/set", { update: { [id]: { catchAllAddress: v } } });
  if (!updatedOk(r, id)) {
    const detail = setError(r, "notUpdated", id);
    throw new AdminError(`The mail server refused the change (${detail ?? "unknown"}).`, codeOf(detail));
  }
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

/* ---------------------------------------------------------------- own profile */
// Settings → My account: any signed-in person reads and edits their own name, language and time
// zone. Done with the admin key (the user's own tokens lack Stalwart's "settings" scope), always on
// the account whose address is the caller's session email.

export type OwnProfile = { account: AdminAccount; locale: string | null; timeZone: string | null; groups: string[] };

async function ownRaw(email: string): Promise<{ raw: Raw; account: AdminAccount; domain: string }> {
  const want = email.trim().toLowerCase();
  const domain = want.slice(want.lastIndexOf("@") + 1);
  const { list, byId } = await rawAccounts(domain);
  const raw = list.find((a) => a["@type"] === "User" && String(a.emailAddress ?? "").toLowerCase() === want);
  if (!raw) throw new AdminError(`No account ${email}.`, "not_found");
  return { raw, account: toAccount(raw, byId), domain };
}

export async function getOwnProfile(email: string): Promise<OwnProfile> {
  const { account, domain } = await ownRaw(email);
  const r = await admin("x:Account/get", { ids: [account.id], properties: ["locale", "timeZone"] });
  const row = ((r.list as Raw[]) ?? [])[0] ?? {};
  const groups = (await listGroups(domain)).filter((g) => account.groupIds.includes(g.id)).map((g) => g.email);
  return {
    account,
    locale: typeof row.locale === "string" ? row.locale : null,
    timeZone: typeof row.timeZone === "string" ? row.timeZone : null,
    groups,
  };
}

export async function updateOwnProfile(email: string, patch: { name?: string; locale?: string; timeZone?: string | null }): Promise<void> {
  const { account } = await ownRaw(email);
  const p: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const v = patch.name.trim().slice(0, 120);
    if (!v) throw new AdminError("Write a name.", "invalid");
    p.description = v;
  }
  if (patch.locale !== undefined) p.locale = patch.locale;
  if (patch.timeZone !== undefined) p.timeZone = patch.timeZone;
  if (Object.keys(p).length) await updateAccount(account.id, p);
}

/* ------------------------------------------------------- keys for the assistant */

// Same grant as a user-made MCP token (lib/mcp/credential.ts): authenticate plus data permissions,
// and destroying API keys so revoking the token can delete its own key.
const KEY_KEEP = /^(authenticate$|jmap|email|calendar|dav)/;
let adminPermsCache: { at: number; list: string[] } | null = null;

async function adminPermissions(): Promise<string[]> {
  if (adminPermsCache && Date.now() - adminPermsCache.at < SESSION_TTL) return adminPermsCache.list;
  const res = await fetch(`${env.issuer}/api/account`, { headers: { Authorization: `Bearer ${key()}` }, cache: "no-store" });
  if (!res.ok) throw new AdminError(`The mail server refused the admin key (${res.status}).`);
  const body = (await res.json()) as { permissions?: unknown };
  const list = Array.isArray(body.permissions) ? body.permissions.filter((p): p is string => typeof p === "string") : [];
  adminPermsCache = { at: Date.now(), list };
  return list;
}

/**
 * Creates an API key inside someone's account (the admin key needs sysApiKeyCreate), so the
 * built-in assistant can act as them without them setting anything up.
 */
export async function createApiKeyFor(accountId: string, description: string): Promise<{ apiKey: string; id: string; accountId: string }> {
  const granted = Object.fromEntries((await adminPermissions()).filter((p) => KEY_KEEP.test(p) || p === "sysApiKeyDestroy").map((p) => [p, true] as const));
  const r = await admin("x:ApiKey/set", { accountId, create: { k: { description: description.slice(0, 100), permissions: { "@type": "Replace", permissions: granted } } } });
  const made = (r.created as Record<string, { id?: string; secret?: string }> | undefined)?.k;
  if (made?.id && made.secret?.startsWith("API_")) return { apiKey: made.secret, id: String(made.id), accountId };
  const detail = setError(r, "notCreated", "k");
  throw new AdminError(`The mail server did not create the key (${detail ?? "unknown"}).`, codeOf(detail));
}
