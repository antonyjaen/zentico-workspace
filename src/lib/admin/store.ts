// Domain administration by the agent: the organization's rules (which admin actions need the
// admin's Approve in the chat), the audit log of every admin action, and temporary passwords
// waiting to be revealed once to the admin who asked for them. Server-only.
// ${DATA_DIR:-./data}/admin.sqlite. Rules are per email domain (each admin manages their own).
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { seal, unseal } from "../crypto";

type SQLValue = null | number | bigint | string | Uint8Array;
type Row = Record<string, SQLValue>;
type Statement = {
  run(...params: SQLValue[]): { changes: number | bigint };
  get(...params: SQLValue[]): Row | undefined;
  all(...params: SQLValue[]): Row[];
};
type Database = { exec(sql: string): void; prepare(sql: string): Statement };

const { DatabaseSync } = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule("node:sqlite") as {
  DatabaseSync: new (path: string, options?: { timeout?: number }) => Database;
};

const MIGRATIONS = [
  `
  CREATE TABLE rules (
    domain TEXT NOT NULL,
    action TEXT NOT NULL,
    mode TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated INTEGER NOT NULL,
    PRIMARY KEY (domain, action)
  );
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    domain TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    detail TEXT,
    ok INTEGER NOT NULL
  );
  CREATE INDEX audit_domain ON audit(domain, id);
  CREATE TABLE secrets (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    label TEXT NOT NULL,
    sealed TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  `,
  // The organization's model key for the built-in assistant (sealed; hint = last characters, the
  // only part ever shown back) and the prices admins use to estimate its cost, in USD per million
  // tokens. Per email domain; used instead of the server's MINIMAX_API_KEY.
  `
  CREATE TABLE org_ai (
    domain TEXT PRIMARY KEY,
    sealed TEXT,
    hint TEXT,
    price_in REAL NOT NULL,
    price_out REAL NOT NULL,
    updated_by TEXT NOT NULL,
    updated INTEGER NOT NULL
  );
  -- Tokens the built-in assistant used, per user, day (UTC, YYYY-MM-DD), whose key paid
  -- (own = the user's, org = the organization's or the server's) and model.
  CREATE TABLE ai_usage (
    domain TEXT NOT NULL,
    user_email TEXT NOT NULL,
    day TEXT NOT NULL,
    source TEXT NOT NULL,
    model TEXT NOT NULL,
    requests INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    PRIMARY KEY (domain, user_email, day, source, model)
  );
  `,
];

function open(): Database {
  const dir = resolve(process.env.DATA_DIR?.trim() || "./data");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "admin.sqlite"), { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return db;
}

const g = globalThis as typeof globalThis & { __zwAdminDb?: Database };
const db = () => (g.__zwAdminDb ??= open());
const norm = (s: string) => s.trim().toLowerCase();

/* -------------------------------------------------------------------- rules */

/** What an admin can ask the agent to do. Listing accounts is always allowed and only audited. */
export const ADMIN_ACTIONS = ["account_create", "password_reset", "twofa_reset", "mail_read"] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];
/** ask: the agent waits for the admin's Approve in the chat; auto: it acts directly (still audited). */
export type RuleMode = "ask" | "auto";
const DEFAULT_MODE: RuleMode = "ask";

export function rulesOf(domain: string): Record<AdminAction, RuleMode> {
  const out = Object.fromEntries(ADMIN_ACTIONS.map((a) => [a, DEFAULT_MODE])) as Record<AdminAction, RuleMode>;
  for (const r of db().prepare("SELECT action, mode FROM rules WHERE domain = ?").all(norm(domain))) {
    const a = String(r.action) as AdminAction;
    if (ADMIN_ACTIONS.includes(a) && (r.mode === "ask" || r.mode === "auto")) out[a] = r.mode;
  }
  return out;
}

export function setRule(domain: string, action: AdminAction, mode: RuleMode, by: string): void {
  db()
    .prepare(
      `INSERT INTO rules (domain, action, mode, updated_by, updated) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(domain, action) DO UPDATE SET mode = excluded.mode, updated_by = excluded.updated_by, updated = excluded.updated`,
    )
    .run(norm(domain), action, mode, norm(by), Date.now());
}

/* -------------------------------------------------------------------- audit */

export type AuditEntry = { id: number; at: number; actor: string; action: string; target: string; detail: string | null; ok: boolean };

export function audit(e: { actor: string; domain: string; action: string; target: string; detail?: string | null; ok: boolean }): void {
  db()
    .prepare("INSERT INTO audit (at, actor, domain, action, target, detail, ok) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(Date.now(), norm(e.actor), norm(e.domain), e.action, e.target.slice(0, 200), e.detail?.slice(0, 500) ?? null, e.ok ? 1 : 0);
}

/** The latest admin actions on one domain or several (an admin who manages them all sees them all). */
export function listAudit(domain: string | string[], limit = 100): AuditEntry[] {
  const list = (Array.isArray(domain) ? domain : [domain]).map(norm);
  if (!list.length) return [];
  return db()
    .prepare(`SELECT * FROM audit WHERE domain IN (${list.map(() => "?").join(",")}) ORDER BY id DESC LIMIT ?`)
    .all(...list, limit)
    .map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      actor: String(r.actor),
      action: String(r.action),
      target: String(r.target),
      detail: r.detail == null ? null : String(r.detail),
      ok: Number(r.ok) === 1,
    }));
}

/* ------------------------------------------------------------------ secrets */

/** A temporary password stays revealable for a day, once. */
const SECRET_TTL = 24 * 3_600_000;

export async function keepSecret(owner: string, label: string, secret: string): Promise<string> {
  const id = randomUUID();
  db().prepare("DELETE FROM secrets WHERE created < ?").run(Date.now() - SECRET_TTL);
  db().prepare("INSERT INTO secrets (id, owner, label, sealed, created) VALUES (?, ?, ?, ?, ?)").run(id, norm(owner), label.slice(0, 200), await seal(secret), Date.now());
  return id;
}

/** Returns the secret to its owner and forgets it; null when unknown, expired, already shown or not theirs. */
export async function revealSecret(owner: string, id: string): Promise<{ label: string; secret: string } | null> {
  const row = db().prepare("SELECT * FROM secrets WHERE id = ? AND owner = ?").get(id, norm(owner));
  if (!row) return null;
  db().prepare("DELETE FROM secrets WHERE id = ?").run(id);
  if (Number(row.created) < Date.now() - SECRET_TTL) return null;
  const secret = await unseal<string>(String(row.sealed));
  return secret ? { label: String(row.label), secret } : null;
}

/* ------------------------------------------------------------ assistant key */

/** Default estimate, USD per million tokens (MiniMax's list price for its M-series models). */
export const DEFAULT_PRICES = { in: 0.3, out: 1.2 } as const;

export type OrgAi = { hint: string | null; priceIn: number; priceOut: number; updatedBy: string | null; updated: number | null };

const orgAiRow = (domain: string) => db().prepare("SELECT * FROM org_ai WHERE domain = ?").get(norm(domain));

export function orgAiOf(domain: string): OrgAi {
  const r = orgAiRow(domain);
  if (!r) return { hint: null, priceIn: DEFAULT_PRICES.in, priceOut: DEFAULT_PRICES.out, updatedBy: null, updated: null };
  return {
    hint: r.sealed ? String(r.hint ?? "") : null,
    priceIn: Number(r.price_in),
    priceOut: Number(r.price_out),
    updatedBy: String(r.updated_by),
    updated: Number(r.updated),
  };
}

/** The organization's own key, unsealed; null when it has none. */
export async function orgAiKey(domain: string): Promise<string | null> {
  const r = orgAiRow(domain);
  return r?.sealed ? ((await unseal<string>(String(r.sealed))) ?? null) : null;
}

export const orgHasAiKey = (domain: string) => !!orgAiRow(domain)?.sealed;
export const anyOrgAiKey = () => db().prepare("SELECT 1 FROM org_ai WHERE sealed IS NOT NULL LIMIT 1").get() !== undefined;

function upsertOrgAi(domain: string, by: string, patch: { sealed?: string | null; hint?: string | null; priceIn?: number; priceOut?: number }): void {
  const cur = orgAiRow(domain);
  db()
    .prepare(
      `INSERT INTO org_ai (domain, sealed, hint, price_in, price_out, updated_by, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(domain) DO UPDATE SET sealed = excluded.sealed, hint = excluded.hint, price_in = excluded.price_in,
         price_out = excluded.price_out, updated_by = excluded.updated_by, updated = excluded.updated`,
    )
    .run(
      norm(domain),
      patch.sealed !== undefined ? patch.sealed : ((cur?.sealed as string | null) ?? null),
      patch.hint !== undefined ? patch.hint : ((cur?.hint as string | null) ?? null),
      patch.priceIn ?? (cur ? Number(cur.price_in) : DEFAULT_PRICES.in),
      patch.priceOut ?? (cur ? Number(cur.price_out) : DEFAULT_PRICES.out),
      norm(by),
      Date.now(),
    );
}

export async function setOrgAiKey(domain: string, key: string | null, by: string): Promise<void> {
  upsertOrgAi(domain, by, key ? { sealed: await seal(key), hint: key.slice(-4) } : { sealed: null, hint: null });
}

export function setOrgAiPrices(domain: string, priceIn: number, priceOut: number, by: string): void {
  upsertOrgAi(domain, by, { priceIn, priceOut });
}

/* ------------------------------------------------------------ assistant usage */

export type UsageSource = "own" | "org";

export function recordAiUsage(u: { email: string; source: UsageSource; model: string; input: number; output: number }): void {
  const email = norm(u.email);
  const domain = email.slice(email.lastIndexOf("@") + 1);
  const day = new Date().toISOString().slice(0, 10);
  db()
    .prepare(
      `INSERT INTO ai_usage (domain, user_email, day, source, model, requests, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(domain, user_email, day, source, model) DO UPDATE SET requests = requests + 1,
         input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`,
    )
    .run(domain, email, day, u.source, u.model.slice(0, 100), Math.max(0, Math.round(u.input)), Math.max(0, Math.round(u.output)));
}

export type UsageRow = { email: string; source: UsageSource; requests: number; input: number; output: number; lastDay: string };

/** Usage per user and key between two days (inclusive, YYYY-MM-DD). */
export function aiUsage(domain: string, from: string, to: string): UsageRow[] {
  return db()
    .prepare(
      `SELECT user_email, source, SUM(requests) AS r, SUM(input_tokens) AS i, SUM(output_tokens) AS o, MAX(day) AS d
       FROM ai_usage WHERE domain = ? AND day >= ? AND day <= ? GROUP BY user_email, source ORDER BY user_email`,
    )
    .all(norm(domain), from, to)
    .map((r) => ({
      email: String(r.user_email),
      source: r.source === "own" ? "own" : "org",
      requests: Number(r.r),
      input: Number(r.i),
      output: Number(r.o),
      lastDay: String(r.d),
    }));
}
