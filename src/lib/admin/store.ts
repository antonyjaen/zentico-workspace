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

export function listAudit(domain: string, limit = 100): AuditEntry[] {
  return db()
    .prepare("SELECT * FROM audit WHERE domain = ? ORDER BY id DESC LIMIT ?")
    .all(norm(domain), limit)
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
