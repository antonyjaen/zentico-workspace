"use server";

// Settings → Administration: workspace admins (WORKSPACE_ADMINS) manage the accounts, groups,
// mailing lists and settings of each email domain on the mail server, one domain at a time (lib/admin/tenant.ts). Every change is
// recorded in the admin audit log (also shown in Settings → Security). Temporary passwords are
// returned only to the admin who asked, once, and never stored.
import { revalidatePath } from "next/cache";
import { checkDns, type DnsCheck } from "@/lib/admin/dns";
import {
  AdminError,
  type AdminErrorCode,
  createAccount,
  createDomain,
  createGroup,
  createMailingList,
  destroyAccount,
  destroyMailingList,
  findAccount,
  findGroup,
  findMailingList,
  getDomain,
  renameAccount,
  renameGroup,
  resetPassword,
  resetTwoFactor,
  setAccountAliases,
  setCatchAll,
  setGroupAliases,
  setGroupMember,
  setQuota,
  setSuspended,
  updateMailingList,
} from "@/lib/admin/stalwart";
import { audit, setOrgAiKey, setOrgAiPrices } from "@/lib/admin/store";
import { getSession } from "@/lib/auth";
import { checkMiniMaxKey, startHostedAgents } from "@/lib/mcp/hosted";
import { isAdmin } from "@/lib/security/store";
import { adminIdentity, domainOfEmail, resolveAdminDomain } from "@/lib/admin/tenant";

export type AdminResult<T = object> = ({ ok: true } & T) | { ok: false; error: AdminErrorCode | "forbidden" | "rejected" | "unreachable" };

const PATH = "/settings/admin";
const GB = 1024 ** 3;
const MAX_QUOTA_GB = 10_000;

type Ctx = { email: string; domain: string };

/**
 * The admin and the domain they act on. Actions that create things or change the domain itself pass
 * the domain the page showed, so a tab left open on another domain can't act on the wrong one;
 * the rest act on an address or id that is checked to belong to the current domain.
 */
async function adminCtx(domain?: unknown): Promise<Ctx | null> {
  const id = await adminIdentity();
  if (!id) return null;
  if (domain !== undefined && typeof domain !== "string") return null;
  const d = await resolveAdminDomain(id, domain as string | undefined);
  return d ? { email: id.admin, domain: d } : null;
}

const str = (v: unknown, max = 320) => (typeof v === "string" ? v.slice(0, max) : "");
const list = (v: unknown, max = 500) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max).map((x) => x.slice(0, 320)) : []);

/** Runs one admin change: checks the admin, audits the outcome, maps refusals to error codes. */
async function run<T extends object>(
  action: string,
  target: (c: Ctx) => string,
  fn: (c: Ctx) => Promise<T>,
  detail?: string,
  domain?: unknown,
): Promise<AdminResult<T>> {
  const c = await adminCtx(domain);
  if (!c) return { ok: false, error: "forbidden" };
  let tgt = c.domain;
  try {
    tgt = target(c) || c.domain;
    const out = await fn(c);
    tgt = target(c) || tgt; // fn may have resolved an id to its address
    audit({ actor: c.email, domain: c.domain, action, target: tgt, detail, ok: true });
    revalidatePath(PATH);
    return { ok: true, ...out };
  } catch (e) {
    if (!(e instanceof AdminError)) console.error(`[admin] ${action} failed:`, e instanceof Error ? e.message : e);
    tgt = target(c) || tgt;
    audit({ actor: c.email, domain: c.domain, action, target: tgt, detail: e instanceof AdminError ? e.message : "Unexpected error", ok: false });
    return { ok: false, error: e instanceof AdminError ? e.code : "failed" };
  }
}

function notSelf(c: Ctx, email: string) {
  if (email.trim().toLowerCase() === c.email) throw new AdminError("You can't do this to your own account.", "invalid");
}

/* ------------------------------------------------------------------ accounts */

export async function createAccountAction(domain: unknown, localPart: unknown, name: unknown): Promise<AdminResult<{ email: string; password: string }>> {
  const local = str(localPart, 64).trim().toLowerCase();
  return run(
    "account_create",
    (c) => `${local}@${c.domain}`,
    async (c) => {
      const { account, password } = await createAccount(c.domain, local, str(name, 120));
      return { email: account.email, password };
    },
    str(name, 120),
    domain,
  );
}

export async function resetPasswordAction(email: unknown): Promise<AdminResult<{ password: string }>> {
  const e = str(email);
  return run("password_reset", () => e, async (c) => ({ password: await resetPassword(await findAccount(c.domain, e)) }));
}

export async function resetTwoFactorAction(email: unknown): Promise<AdminResult<{ password: string }>> {
  const e = str(email);
  return run("twofa_reset", () => e, async (c) => ({ password: await resetTwoFactor(await findAccount(c.domain, e)) }));
}

export async function renameAccountAction(email: unknown, name: unknown): Promise<AdminResult> {
  const e = str(email);
  return run("account_rename", () => e, async (c) => (await renameAccount(await findAccount(c.domain, e), str(name, 120)), {}), str(name, 120));
}

/** `gb`: storage limit in GB, or null/0 for the server default. */
export async function setQuotaAction(email: unknown, gb: unknown): Promise<AdminResult> {
  const e = str(email);
  const n = gb == null || gb === "" ? 0 : Number(gb);
  return run(
    "account_quota",
    () => e,
    async (c) => {
      if (!Number.isFinite(n) || n < 0 || n > MAX_QUOTA_GB) throw new AdminError("Invalid quota.", "invalid");
      await setQuota(await findAccount(c.domain, e), n ? Math.round(n * GB) : null);
      return {};
    },
    n ? `${n} GB` : "default",
  );
}

export async function setSuspendedAction(email: unknown, suspended: unknown): Promise<AdminResult> {
  const e = str(email);
  const on = suspended === true;
  return run(on ? "account_suspend" : "account_resume", () => e, async (c) => {
    notSelf(c, e);
    await setSuspended(await findAccount(c.domain, e), on);
    return {};
  });
}

export async function setAliasesAction(email: unknown, aliases: unknown): Promise<AdminResult> {
  const e = str(email);
  const next = list(aliases, 50);
  return run(
    "account_aliases",
    () => e,
    async (c) => (await setAccountAliases(c.domain, await findAccount(c.domain, e), next), {}),
    next.join(", ") || "none",
  );
}

/** Deletes an account and all its mail; `confirm` must repeat the address. */
export async function deleteAccountAction(email: unknown, confirm: unknown): Promise<AdminResult> {
  const e = str(email).trim().toLowerCase();
  return run("account_delete", () => e, async (c) => {
    notSelf(c, e);
    if (str(confirm).trim().toLowerCase() !== e) throw new AdminError("Confirmation does not match.", "invalid");
    const a = await findAccount(c.domain, e);
    if (a.role !== "User") throw new AdminError("Administrator accounts can't be deleted here.", "admin_account");
    await destroyAccount(a.id);
    return {};
  });
}

/* -------------------------------------------------------------------- groups */

export async function createGroupAction(domain: unknown, localPart: unknown, name: unknown): Promise<AdminResult<{ id: string }>> {
  const local = str(localPart, 64).trim().toLowerCase();
  return run("group_create", (c) => `${local}@${c.domain}`, async (c) => ({ id: (await createGroup(c.domain, local, str(name, 120))).id }), str(name, 120), domain);
}

export async function renameGroupAction(id: unknown, name: unknown): Promise<AdminResult> {
  const gid = str(id, 64);
  let target = gid;
  return run("group_rename", () => target, async (c) => {
    const gr = await findGroup(c.domain, gid);
    target = gr.email;
    await renameGroup(gr, str(name, 120));
    return {};
  });
}

export async function setGroupAliasesAction(id: unknown, aliases: unknown): Promise<AdminResult> {
  const gid = str(id, 64);
  const next = list(aliases, 50);
  let target = gid;
  return run(
    "group_aliases",
    () => target,
    async (c) => {
      const gr = await findGroup(c.domain, gid);
      target = gr.email;
      await setGroupAliases(c.domain, gr, next);
      return {};
    },
    next.join(", ") || "none",
  );
}

export async function setGroupMemberAction(id: unknown, email: unknown, member: unknown): Promise<AdminResult> {
  const gid = str(id, 64);
  const e = str(email);
  const on = member === true;
  let group = gid;
  return run(
    on ? "group_member_add" : "group_member_remove",
    () => (group === gid ? e : `${e} · ${group}`),
    async (c) => {
      const gr = await findGroup(c.domain, gid);
      group = gr.email;
      await setGroupMember(c.domain, gr, e, on);
      return {};
    },
  );
}

export async function deleteGroupAction(id: unknown, confirm: unknown): Promise<AdminResult> {
  const gid = str(id, 64);
  let target = gid;
  return run("group_delete", () => target, async (c) => {
    const gr = await findGroup(c.domain, gid);
    target = gr.email;
    if (str(confirm).trim().toLowerCase() !== gr.email.toLowerCase()) throw new AdminError("Confirmation does not match.", "invalid");
    await destroyAccount(gr.id);
    return {};
  });
}

/* ------------------------------------------------------------- mailing lists */

export async function createListAction(domain: unknown, localPart: unknown, name: unknown, recipients: unknown): Promise<AdminResult<{ id: string }>> {
  const local = str(localPart, 64).trim().toLowerCase();
  return run(
    "list_create",
    (c) => `${local}@${c.domain}`,
    async (c) => ({ id: (await createMailingList(c.domain, local, str(name, 120), list(recipients))).id }),
    str(name, 120),
    domain,
  );
}

export async function updateListAction(id: unknown, patch: { name?: unknown; recipients?: unknown }): Promise<AdminResult> {
  const lid = str(id, 64);
  let target = lid;
  const recipients = patch.recipients === undefined ? undefined : list(patch.recipients);
  return run(
    "list_update",
    () => target,
    async (c) => {
      const l = await findMailingList(c.domain, lid);
      target = l.email;
      await updateMailingList(l, { name: patch.name === undefined ? undefined : str(patch.name, 120), recipients });
      return {};
    },
    recipients ? `${recipients.length} recipients` : undefined,
  );
}

export async function deleteListAction(id: unknown): Promise<AdminResult> {
  const lid = str(id, 64);
  let target = lid;
  return run("list_delete", () => target, async (c) => {
    const l = await findMailingList(c.domain, lid);
    target = l.email;
    await destroyMailingList(l);
    return {};
  });
}

/* -------------------------------------------------------------------- domain */

export async function setCatchAllAction(domain: unknown, address: unknown): Promise<AdminResult> {
  const a = str(address).trim().toLowerCase() || null;
  return run("domain_catchall", (c) => c.domain, async (c) => (await setCatchAll(c.domain, a), {}), a ?? "off", domain);
}

/** Read-only: the domain's DNS records against public DNS (not audited). */
export async function checkDnsAction(domain: unknown): Promise<AdminResult<{ checks: DnsCheck[] }>> {
  const c = await adminCtx(domain);
  if (!c) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, checks: await checkDns((await getDomain(c.domain)).records) };
  } catch (e) {
    return { ok: false, error: e instanceof AdminError ? e.code : "failed" };
  }
}

/* ------------------------------------------------------------ assistant (AI) */

/** Sets the organization's MiniMax key for the built-in assistant, once MiniMax accepts it. */
export async function setOrgAiKeyAction(domain: unknown, raw: unknown): Promise<AdminResult<{ hint: string }>> {
  const c = await adminCtx(domain);
  if (!c) return { ok: false, error: "forbidden" };
  const key = str(raw, 700).trim();
  const check = await checkMiniMaxKey(key);
  if (check !== "ok") {
    audit({ actor: c.email, domain: c.domain, action: "ai_key_set", target: c.domain, detail: `MiniMax: ${check}`, ok: false });
    return { ok: false, error: check };
  }
  await setOrgAiKey(c.domain, key, c.email);
  audit({ actor: c.email, domain: c.domain, action: "ai_key_set", target: c.domain, detail: `…${key.slice(-4)}`, ok: true });
  startHostedAgents();
  revalidatePath(PATH);
  return { ok: true, hint: key.slice(-4) };
}

export async function removeOrgAiKeyAction(domain: unknown): Promise<AdminResult> {
  return run(
    "ai_key_removed",
    (c) => c.domain,
    async (c) => {
      await setOrgAiKey(c.domain, null, c.email);
      return {};
    },
    undefined,
    domain,
  );
}

/** Prices (USD per million tokens) used to estimate what the assistant costs. */
export async function setOrgAiPricesAction(domain: unknown, input: { priceIn?: unknown; priceOut?: unknown }): Promise<AdminResult> {
  const p = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000 ? v : null);
  const priceIn = p(input.priceIn);
  const priceOut = p(input.priceOut);
  return run("ai_prices_set", (c) => c.domain, async (c) => {
    if (priceIn === null || priceOut === null) throw new AdminError("Invalid price.", "invalid");
    setOrgAiPrices(c.domain, priceIn, priceOut, c.email);
    return {};
  }, `in ${priceIn} / out ${priceOut} USD per 1M tokens`, domain);
}

/* ------------------------------------------------------------ adding domains */

/** Adds a new email domain to the mail server (a new tenant); audited under the new domain. */
export async function addDomainAction(name: unknown): Promise<AdminResult<{ domain: string }>> {
  const id = await adminIdentity();
  if (!id) return { ok: false, error: "forbidden" };
  const want = str(name, 253).trim().toLowerCase();
  try {
    const domain = await createDomain(want);
    audit({ actor: id.admin, domain, action: "domain_create", target: domain, ok: true });
    revalidatePath(PATH);
    return { ok: true, domain };
  } catch (e) {
    if (!(e instanceof AdminError)) console.error("[admin] domain_create failed:", e instanceof Error ? e.message : e);
    audit({ actor: id.admin, domain: domainOfEmail(id.admin), action: "domain_create", target: want || "?", detail: e instanceof AdminError ? e.message : "Unexpected error", ok: false });
    return { ok: false, error: e instanceof AdminError ? e.code : "failed" };
  }
}
