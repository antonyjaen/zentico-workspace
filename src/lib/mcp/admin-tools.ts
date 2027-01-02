// Domain administration for workspace admins (WORKSPACE_ADMINS), over every email domain on the mail
// server (their own by default; `domain`, or the domain of the email given, picks another):
// domains, accounts, shared mailboxes, passwords and 2FA, and reading other people's mail. Only
// listed for admins and checked again on every call. The organization's rules (lib/admin/store)
// decide which actions wait for the admin's Approve in the chat; every action is audited.
// Passwords never reach the model: they are kept sealed and the admin reveals them once from a
// card in the chat (```zui {"type":"secret"} block, POST /api/admin/secrets/<id>).
import { checkDns } from "../admin/dns";
import { RECOMMENDED_MAILBOXES } from "../admin/recommended";
import { manageableDomains } from "../admin/tenant";
import {
  AdminError,
  createAccount,
  createDomain,
  createGroup,
  findGroup,
  freeLocalParts,
  getDomain,
  listGroups,
  setGroupMember,
  findAccount,
  listAccounts,
  otpOn,
  readThreadOf,
  resetPassword,
  resetTwoFactor,
  searchMailOf,
  type AdminAccount,
} from "../admin/stalwart";
import { audit, keepSecret, rulesOf, type AdminAction } from "../admin/store";
import { getPolicy, GRACE_DAYS, isAdmin, setRequire2fa } from "../security/store";
import { awaitConfirmation } from "./agent";
import { id, int, str, ToolError, type Args } from "./args";
import { B, I, S, type Tool, type ToolContext } from "./kit";

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/**
 * The domain a call acts on: `domain` when given, else the domain of `email`, else the admin's own.
 * It must be a domain on the mail server (admins manage them all).
 */
async function domainFor(ctx: ToolContext, args: Args = {}, email?: string): Promise<string> {
  if (!isAdmin(ctx.session.email)) throw new ToolError("Only workspace admins can use admin tools.");
  const asked = (str(args, "domain", { max: 253 }) ?? "").trim().toLowerCase();
  const want = asked || (email ? domainOf(email) : domainOf(ctx.session.email));
  const all = await manageableDomains(ctx.session.email);
  if (!all.includes(want)) throw new ToolError(`${want} is not a domain on this mail server. admin_list_domains lists them; admin_add_domain adds one.`);
  return want;
}

const DOMAIN = S("Which domain (default: the email's domain, else yours). admin_list_domains lists them.");

// Mailboxes already approved for reading within one command (one Approve per mailbox per request).
const g = globalThis as typeof globalThis & { __zwAdminApproved?: Map<string, number> };
const approved = (g.__zwAdminApproved ??= new Map());
const APPROVAL_TTL = 30 * 60_000;

/** Applies the organization's rule for `action`: returns when allowed, throws a ToolError otherwise. */
async function gate(ctx: ToolContext, domain: string, tool: string, action: AdminAction, summary: string, target: string, onceKey?: string): Promise<void> {
  if (rulesOf(domain)[action] === "auto") return;
  const key = onceKey && ctx.commandId ? `${ctx.commandId}|${onceKey}` : null;
  if (key && (approved.get(key) ?? 0) > Date.now()) return;
  if (ctx.commandId == null) {
    throw new ToolError("Your organization's rules require the admin's approval for this. Ask from the Zentico Assistant, where you can approve it.");
  }
  const c = await awaitConfirmation(ctx.commandId, ctx.session.email, tool, summary);
  if (!c.ok) {
    audit({ actor: ctx.session.email, domain, action, target, detail: "not_approved", ok: false });
    throw new ToolError("Not confirmed by the user");
  }
  if (key) {
    approved.set(key, Date.now() + APPROVAL_TTL);
    for (const [k, until] of approved) if (until < Date.now()) approved.delete(k);
  }
}

/** Runs an admin action, auditing its outcome; AdminErrors become tool errors. */
async function audited<T>(ctx: ToolContext, domain: string, action: string, target: string, run: () => Promise<T>, detail?: string): Promise<T> {
  try {
    const out = await run();
    audit({ actor: ctx.session.email, domain, action, target, detail, ok: true });
    return out;
  } catch (e) {
    const message = e instanceof AdminError || e instanceof ToolError ? e.message : "Unexpected error";
    audit({ actor: ctx.session.email, domain, action, target, detail: message, ok: false });
    if (e instanceof AdminError) throw new ToolError(e.message);
    throw e;
  }
}

async function secretCard(ctx: ToolContext, label: string, password: string) {
  const sid = await keepSecret(ctx.session.email, label, password);
  return {
    temporaryPassword: "(not shown to you: the admin reveals it once from the card)",
    secretCard: "```zui\n" + JSON.stringify({ type: "secret", id: sid, label }) + "\n```",
    instructions:
      "Put secretCard in your answer exactly as given (it renders a 'reveal password' button for the admin, valid 24 h, once). Never ask for, guess or repeat the password. Tell the admin to share it privately and that the person should change it after signing in.",
  };
}

const emailArg = (a: Args) => {
  const e = str(a, "email", { required: true, max: 320 }).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(e)) throw new ToolError('"email" must be an email address');
  return e;
};

const view = (a: AdminAccount, twoFactor?: boolean) => ({
  email: a.email,
  name: a.name,
  admin: a.role !== "User" || undefined,
  createdAt: a.createdAt ?? undefined,
  usedMB: Math.round(a.usedBytes / 1048576),
  aliases: a.aliases.length ? a.aliases : undefined,
  suspended: a.suspended || undefined,
  twoFactor,
});

/** The workspace-wide 2FA policy (Settings → Security), as the agent sees it. */
const policyView = () => {
  const p = getPolicy();
  return { required: p.required, enforcedFrom: p.required && p.enforceAfter ? new Date(p.enforceAfter).toISOString() : undefined };
};

export const ADMIN_TOOLS: Tool[] = [
  {
    name: "admin_list_accounts",
    admin: true,
    description:
      "Admins only: lists the mail accounts of a domain (email, name, storage used, whether 2FA is on). Optional `query` filters by email or name.",
    inputSchema: { type: "object", properties: { query: S("Filter by email or name (substring)."), domain: DOMAIN } },
    async run(args, ctx) {
      const domain = await domainFor(ctx, args);
      const q = (str(args, "query", { max: 100 }) ?? "").trim().toLowerCase();
      return audited(ctx, domain, "accounts_list", domain, async () => {
        const all = await listAccounts(domain);
        const hits = q ? all.filter((a) => a.email.toLowerCase().includes(q) || a.name.toLowerCase().includes(q)) : all;
        const otp = await Promise.all(hits.slice(0, 100).map((a) => otpOn(a.id).catch(() => undefined)));
        return { domain, total: hits.length, require2fa: policyView(), accounts: hits.slice(0, 100).map((a, i) => view(a, otp[i])) };
      });
    },
  },
  {
    name: "admin_create_account",
    admin: true,
    write: true,
    ownConfirmation: true,
    description:
      "Admins only: creates a mail account in a domain with a generated temporary password. The password is never returned to you; the result has a secretCard to include in your answer so the admin can reveal it once.",
    inputSchema: {
      type: "object",
      properties: {
        localPart: S('The address before the @ (e.g. "maria.lopez").'),
        name: S("The person's full name."),
        domain: DOMAIN,
      },
      required: ["localPart", "name"],
    },
    async run(args, ctx) {
      const domain = await domainFor(ctx, args);
      const local = str(args, "localPart", { required: true, max: 64 }).trim().toLowerCase();
      const name = str(args, "name", { required: true, max: 120 }).trim();
      const target = `${local}@${domain}`;
      await gate(ctx, domain, "admin_create_account", "account_create", `create the account ${target} (${name})`, target);
      const { account, password } = await audited(ctx, domain, "account_create", target, () => createAccount(domain, local, name), name);
      return { created: true, account: view(account, false), ...(await secretCard(ctx, `Contraseña temporal de ${account.email}`, password)) };
    },
  },
  {
    name: "admin_reset_password",
    admin: true,
    write: true,
    ownConfirmation: true,
    description:
      "Admins only: sets a new generated temporary password on an account of any domain on the server (its 2FA stays as it was). The password is never returned to you; include the result's secretCard in your answer.",
    inputSchema: { type: "object", properties: { email: S("The account's email address.") }, required: ["email"] },
    async run(args, ctx) {
      const email = emailArg(args);
      const domain = await domainFor(ctx, {}, email);
      await gate(ctx, domain, "admin_reset_password", "password_reset", `reset the password of ${email}`, email);
      const password = await audited(ctx, domain, "password_reset", email, async () => resetPassword(await findAccount(domain, email)));
      return { reset: true, email, ...(await secretCard(ctx, `Nueva contraseña temporal de ${email}`, password)) };
    },
  },
  {
    name: "admin_reset_2fa",
    admin: true,
    write: true,
    ownConfirmation: true,
    description:
      "Admins only: turns off two-step verification (2FA) on an account of any domain on the server, for someone who lost their authenticator. This also sets a new temporary password (the mail server ties 2FA to the password). Include the result's secretCard in your answer.",
    inputSchema: { type: "object", properties: { email: S("The account's email address.") }, required: ["email"] },
    async run(args, ctx) {
      const email = emailArg(args);
      const domain = await domainFor(ctx, {}, email);
      await gate(ctx, domain, "admin_reset_2fa", "twofa_reset", `turn off 2FA (and set a new temporary password) for ${email}`, email);
      const password = await audited(ctx, domain, "twofa_reset", email, async () => resetTwoFactor(await findAccount(domain, email)));
      return { twoFactorOff: true, email, ...(await secretCard(ctx, `Contraseña temporal de ${email} (2FA desactivado)`, password)) };
    },
  },
  {
    name: "admin_require_2fa",
    admin: true,
    write: true,
    description:
      "Admins only: turns on or off the workspace policy that requires two-step verification (2FA). While on, anyone without 2FA is sent to set it up when they sign in (after the grace period) and nobody can turn theirs off. Same as Settings → Security → Workspace policy. admin_list_accounts shows the current policy.",
    inputSchema: {
      type: "object",
      properties: {
        required: B("true to require 2FA, false to make it optional."),
        graceDays: I("Days people get to set it up before it is enforced: 0 or 7.", 0, 7, 7),
      },
      required: ["required"],
    },
    async run(args, ctx) {
      const domain = await domainFor(ctx);
      if (typeof args.required !== "boolean") throw new ToolError('"required" must be true or false');
      const required = args.required;
      const graceDays = int(args, "graceDays", { min: 0, max: 7, def: 7 });
      if (!(GRACE_DAYS as readonly number[]).includes(graceDays)) throw new ToolError('"graceDays" must be 0 or 7');
      return audited(
        ctx,
        domain,
        required ? "policy_2fa_on" : "policy_2fa_off",
        domain,
        async () => {
          setRequire2fa(required, graceDays, ctx.session.email);
          return { require2fa: policyView(), url: "/settings/security" };
        },
        required ? `grace ${graceDays}d` : undefined,
      );
    },
  },
  {
    name: "admin_search_mail",
    admin: true,
    ownConfirmation: true,
    description:
      "Admins only: searches another person's mailbox (newest first). Access follows your organization's rules (it may wait for the admin's approval) and is always recorded in the audit log. Use admin_read_mail_thread to read one conversation.",
    inputSchema: {
      type: "object",
      properties: {
        email: S("Whose mailbox (an account of any domain on the server)."),
        query: S("Full-text search."),
        from: S("Only mail from this sender."),
        after: S("Only mail received after this ISO date-time."),
        limit: I("Results (1-50).", 1, 50, 20),
      },
      required: ["email"],
    },
    async run(args, ctx) {
      const email = emailArg(args);
      const domain = await domainFor(ctx, {}, email);
      const account = await findAccount(domain, email).catch((e) => {
        throw e instanceof AdminError ? new ToolError(e.message) : e;
      });
      if (account.email.toLowerCase() === ctx.session.email.toLowerCase()) throw new ToolError("That is your own mailbox: use mail_search.");
      const o = { text: str(args, "query", { max: 300 }), from: str(args, "from", { max: 320 }), after: str(args, "after", { max: 40 }), limit: int(args, "limit", { min: 1, max: 50, def: 20 }) };
      await gate(ctx, domain, "admin_search_mail", "mail_read", `read the mailbox of ${account.email}`, account.email, account.email);
      return audited(ctx, domain, "mail_search", account.email, () => searchMailOf(account, o), [o.text && `text "${o.text}"`, o.from && `from ${o.from}`].filter(Boolean).join(", ") || "recent");
    },
  },
  {
    name: "admin_read_mail_thread",
    admin: true,
    ownConfirmation: true,
    description: "Admins only: reads one conversation (from admin_search_mail) in another person's mailbox, as text. Audited like admin_search_mail.",
    inputSchema: {
      type: "object",
      properties: { email: S("Whose mailbox."), threadId: S("Thread id from admin_search_mail.") },
      required: ["email", "threadId"],
    },
    async run(args, ctx) {
      const email = emailArg(args);
      const domain = await domainFor(ctx, {}, email);
      const threadId = id(args, "threadId", { required: true });
      const account = await findAccount(domain, email).catch((e) => {
        throw e instanceof AdminError ? new ToolError(e.message) : e;
      });
      await gate(ctx, domain, "admin_read_mail_thread", "mail_read", `read the mailbox of ${account.email}`, account.email, account.email);
      const messages = await audited(ctx, domain, "mail_read", account.email, () => readThreadOf(account, threadId), `thread ${threadId}`);
      return { mailbox: account.email, messages, note: "This is another person's private mail: share only what the admin asked for." };
    },
  },
  {
    name: "admin_list_domains",
    admin: true,
    description:
      "Admins only: lists the email domains (tenants) on the mail server that you can manage. Every other admin_ tool takes `domain` to act on one of them.",
    inputSchema: { type: "object", properties: {} },
    async run(_args, ctx) {
      const own = await domainFor(ctx);
      const all = await manageableDomains(ctx.session.email);
      return { yours: own, domains: all, url: "/settings/admin" };
    },
  },
  {
    name: "admin_add_domain",
    admin: true,
    write: true,
    description:
      "Admins only: adds a new email domain (a new tenant) to the mail server. Returns the DNS records the domain owner must publish at their DNS provider (MX, SPF, DKIM, DMARC…) and the recommended shared mailboxes to create next (admin_create_shared_mailbox). Mail won't arrive until the MX record is published.",
    inputSchema: { type: "object", properties: { domain: S('The domain name, like "example.com".') }, required: ["domain"] },
    async run(args, ctx) {
      if (!isAdmin(ctx.session.email)) throw new ToolError("Only workspace admins can use admin tools.");
      const want = str(args, "domain", { required: true, max: 253 }).trim().toLowerCase();
      const domain = await audited(ctx, want, "domain_create", want, () => createDomain(want));
      const info = await getDomain(domain).catch(() => null);
      return {
        created: domain,
        dnsToPublish: info?.records.filter((r) => r.type !== "TLSA").map((r) => ({ type: r.type, name: r.name, value: r.value })) ?? [],
        recommendedMailboxes: RECOMMENDED_MAILBOXES.map((m) => `${m.local}@${domain}`),
        url: `/settings/admin?d=${domain}&tab=domain`,
        next: "Tell the admin to publish these DNS records, then offer to create the recommended shared mailboxes.",
      };
    },
  },
  {
    name: "admin_domain_status",
    admin: true,
    description:
      "Admins only: checks a domain's setup: each DNS record the mail server needs against public DNS (ok / missing / different), and which recommended shared mailboxes (info@, soporte@, ventas@, facturacion@, postmaster@, abuse@) don't exist yet.",
    inputSchema: { type: "object", properties: { domain: DOMAIN } },
    async run(args, ctx) {
      const domain = await domainFor(ctx, args);
      const info = await getDomain(domain).catch((e) => {
        throw e instanceof AdminError ? new ToolError(e.message) : e;
      });
      const checks = await checkDns(info.records.filter((r) => r.type !== "TLSA"));
      const missing = await freeLocalParts(domain, RECOMMENDED_MAILBOXES.map((m) => m.local)).catch(() => []);
      return {
        domain,
        dnsProblems: checks.filter((c) => c.status !== "ok").map((c) => ({ type: c.type, name: c.name, expected: c.value, status: c.status, found: c.found })),
        dnsOk: checks.filter((c) => c.status === "ok").length,
        recommendedMailboxesMissing: missing.map((l) => `${l}@${domain}`),
        catchAll: info.catchAll,
        url: `/settings/admin?d=${domain}&tab=domain`,
      };
    },
  },
  {
    name: "admin_create_shared_mailbox",
    admin: true,
    write: true,
    description:
      "Admins only: creates a shared mailbox (a group like soporte@ or ventas@ that its members can open) in a domain, optionally adding members (accounts of the same domain). Recommended for every domain: info, soporte, ventas, facturacion, postmaster, abuse.",
    inputSchema: {
      type: "object",
      properties: {
        localPart: S('The address before the @ (e.g. "soporte").'),
        name: S('Display name (e.g. "Soporte").'),
        members: { type: "array", items: { type: "string" }, description: "Emails of accounts of that domain to add as members." },
        domain: DOMAIN,
      },
      required: ["localPart", "name"],
    },
    async run(args, ctx) {
      const domain = await domainFor(ctx, args);
      const local = str(args, "localPart", { required: true, max: 64 }).trim().toLowerCase();
      const name = str(args, "name", { required: true, max: 120 }).trim();
      const members = Array.isArray(args.members) ? args.members.filter((m): m is string => typeof m === "string").slice(0, 50) : [];
      const target = `${local}@${domain}`;
      const group = await audited(ctx, domain, "group_create", target, () => createGroup(domain, local, name), name);
      const added: string[] = [];
      const failed: { email: string; error: string }[] = [];
      for (const m of members) {
        try {
          await audited(ctx, domain, "group_member_add", target, async () => setGroupMember(domain, await findGroup(domain, group.id), m, true), m);
          added.push(m.toLowerCase());
        } catch (e) {
          failed.push({ email: m, error: e instanceof Error ? e.message : "failed" });
        }
      }
      const others = (await listGroups(domain).catch(() => [])).length;
      return { created: group.email, members: added, failed: failed.length ? failed : undefined, groupsInDomain: others, url: `/settings/admin?d=${domain}&tab=groups` };
    },
  },
];
