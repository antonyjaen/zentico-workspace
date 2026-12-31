// The Dashboard's server state. Server-only.
// ${DATA_DIR:-./data}/dashboard.sqlite holds the Dashboard's Claude chat turns (each one a command
// for the user's own bridge, see src/lib/dashboard/commands.ts), the classic per-user widget
// documents (read once to migrate them into `Zentico UI/` files) and, since the UI moved to files
// in the user's Drive, the tables of src/lib/ui/store.ts (last valid UI, undo snapshots, mod grants
// and storage, gallery). Every function takes the acting user's email and scopes its queries by it.
// Single instance: the change notifier below is in memory.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isFinalTurn, sanitizeDoc, type DashboardDoc, type TurnStatus, type TurnView } from "@/app/(apps)/widgets/model";
import { getCommand } from "../mcp/agent";

type SQLValue = null | number | bigint | string | Uint8Array;
type Row = Record<string, SQLValue>;
type Statement = {
  run(...params: SQLValue[]): { changes: number | bigint };
  get(...params: SQLValue[]): Row | undefined;
  all(...params: SQLValue[]): Row[];
};
type Database = { exec(sql: string): void; prepare(sql: string): Statement };

// Loaded at runtime so neither webpack nor Turbopack tries to bundle the builtin.
const { DatabaseSync } = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule("node:sqlite") as {
  DatabaseSync: new (path: string, options?: { timeout?: number }) => Database;
};

const MIGRATIONS = [
  `
  CREATE TABLE dashboards (
    user_email TEXT PRIMARY KEY,
    doc TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE TABLE versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_email TEXT NOT NULL,
    doc TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  CREATE INDEX versions_user ON versions(user_email, id);
  CREATE TABLE turns (
    id TEXT PRIMARY KEY,
    user_email TEXT NOT NULL,
    text TEXT NOT NULL,
    command_id TEXT,
    status TEXT NOT NULL,
    result TEXT,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE INDEX turns_user ON turns(user_email, created);
  `,
  `
  CREATE TABLE ui_state (
    user_email TEXT PRIMARY KEY,
    folder_id TEXT,
    sig TEXT,
    valid_sig TEXT,
    compiled TEXT,
    files TEXT,
    errors TEXT NOT NULL DEFAULT '[]',
    updated INTEGER NOT NULL
  );
  CREATE TABLE ui_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_email TEXT NOT NULL,
    files TEXT NOT NULL,
    reason TEXT,
    created INTEGER NOT NULL
  );
  CREATE INDEX ui_history_user ON ui_history(user_email, id);
  CREATE TABLE ui_grants (
    user_email TEXT NOT NULL,
    mod_id TEXT NOT NULL,
    perms TEXT NOT NULL,
    always TEXT NOT NULL DEFAULT '[]',
    updated INTEGER NOT NULL,
    PRIMARY KEY (user_email, mod_id)
  );
  CREATE TABLE ui_storage (
    user_email TEXT NOT NULL,
    mod_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated INTEGER NOT NULL,
    PRIMARY KEY (user_email, mod_id, key)
  );
  CREATE TABLE ui_gallery (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    icon TEXT,
    author_email TEXT NOT NULL,
    author_name TEXT NOT NULL,
    payload TEXT NOT NULL,
    permissions TEXT NOT NULL DEFAULT '[]',
    installs INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL
  );
  CREATE INDEX ui_gallery_created ON ui_gallery(created);
  CREATE TABLE ui_mod_asks (
    command_id TEXT PRIMARY KEY,
    user_email TEXT NOT NULL,
    mod_id TEXT NOT NULL,
    mod_name TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  `,
  // Where the user was ("Customize with Claude" from another app) when they sent a chat message.
  `
  CREATE TABLE ui_chat_where (
    command_id TEXT PRIMARY KEY,
    user_email TEXT NOT NULL,
    app TEXT NOT NULL,
    path TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  `,
  // The agent's steps for a finished turn (JSON array of AgentStep), kept after the command expires.
  `ALTER TABLE turns ADD COLUMN steps TEXT;`,
  // Assistant conversations (/assistant). Their turns carry session_id; the Widgets chat keeps NULL.
  `
  CREATE TABLE chat_sessions (
    id TEXT PRIMARY KEY,
    user_email TEXT NOT NULL,
    title TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE INDEX chat_sessions_user ON chat_sessions(user_email, updated);
  ALTER TABLE turns ADD COLUMN session_id TEXT;
  CREATE INDEX turns_session ON turns(user_email, session_id, created);
  `,
];

function open(): Database {
  const dir = resolve(process.env.DATA_DIR?.trim() || "./data");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "dashboard.sqlite"), { timeout: 5000 });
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

/** ui: the user's UI state changed (new valid UI or new errors); reload: open dashboards should re-sync with Drive. */
/** `file`: a Drive file shown on the Dashboard changed (e.g. a whiteboard the agent drew on). */
export type DashboardEvent = { type: "ui" } | { type: "reload" } | { type: "chat" } | { type: "file"; fileId: string };

const g = globalThis as typeof globalThis & {
  __zwDashDb?: Database;
  __zwDashListeners?: Map<string, Set<(e: DashboardEvent) => void>>;
};
const db = () => (g.__zwDashDb ??= open());
/** The shared database (also used by src/lib/ui/store.ts). */
export const dashboardDb = db;
export type { Database as DashboardDatabase, Row as DashboardRow, SQLValue as DashboardValue };
const listeners = (g.__zwDashListeners ??= new Map());

const norm = (email: string) => email.trim().toLowerCase();
const s = (v: SQLValue | undefined) => (v == null ? "" : String(v));

/* ---------------------------------------------------------------- notifier */

export function publish(email: string, event: DashboardEvent) {
  for (const fn of listeners.get(norm(email)) ?? []) {
    try {
      fn(event);
    } catch {
      // a closed stream unsubscribes itself
    }
  }
}

export function subscribe(email: string, fn: (e: DashboardEvent) => void): () => void {
  const key = norm(email);
  const set = listeners.get(key) ?? new Set();
  set.add(fn);
  listeners.set(key, set);
  return () => {
    set.delete(fn);
    if (!set.size) listeners.delete(key);
  };
}

/* ------------------------------------------------------- classic dashboard */

/** The classic (pre-files) dashboard of a user, if they ever had one; used once for migration. */
export function legacyDashboard(email: string): DashboardDoc | null {
  const row = db().prepare("SELECT doc FROM dashboards WHERE user_email = ?").get(norm(email));
  if (!row) return null;
  try {
    return sanitizeDoc(JSON.parse(s(row.doc)));
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------- chat */

export const TURNS_SHOWN = 60;

function toTurn(r: Row): TurnView {
  return {
    id: s(r.id),
    text: s(r.text),
    createdAt: Number(r.created),
    commandId: r.command_id == null ? null : s(r.command_id),
    status: s(r.status) as TurnStatus,
    progress: null,
    steps: parseSteps(r.steps),
    result: r.result == null ? null : s(r.result),
  };
}

function parseSteps(v: SQLValue | undefined): TurnView["steps"] {
  if (typeof v !== "string" || !v) return [];
  try {
    const a = JSON.parse(v) as unknown;
    return Array.isArray(a) ? (a as TurnView["steps"]) : [];
  } catch {
    return [];
  }
}

export function addTurn(email: string, text: string, commandId: string, status: TurnStatus, sessionId: string | null = null): TurnView {
  const id = randomUUID();
  const now = Date.now();
  db()
    .prepare("INSERT INTO turns (id, user_email, text, command_id, status, created, updated, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, norm(email), text, commandId, status, now, now, sessionId);
  if (sessionId) db().prepare("UPDATE chat_sessions SET updated = ? WHERE id = ? AND user_email = ?").run(now, sessionId, norm(email));
  publish(email, { type: "chat" });
  return { id, text, createdAt: now, commandId, status, progress: null, steps: [], result: null };
}

/**
 * The user's latest turns (oldest first). Unfinished turns are refreshed from the command queue
 * (status, live progress); finished results are copied into the turn so the chat outlives the queue.
 */
export function listTurns(email: string, limit = TURNS_SHOWN, sessionId: string | null = null): TurnView[] {
  const key = norm(email);
  const turns = db()
    .prepare("SELECT * FROM turns WHERE user_email = ? AND session_id IS ? ORDER BY created DESC LIMIT ?")
    .all(key, sessionId, limit)
    .map(toTurn)
    .reverse();
  for (const t of turns) {
    if (isFinalTurn(t.status) || !t.commandId) continue;
    const c = getCommand(t.commandId, email);
    if (!c) {
      t.status = "failed";
      t.result = "This request was lost.";
    } else {
      t.status = c.status;
      t.progress = c.progress;
      t.steps = c.steps;
      t.result = c.result;
    }
    if (isFinalTurn(t.status)) {
      db()
        .prepare("UPDATE turns SET status = ?, result = ?, steps = ?, updated = ? WHERE id = ? AND user_email = ?")
        .run(t.status, t.result, t.steps.length ? JSON.stringify(t.steps) : null, Date.now(), t.id, key);
    }
  }
  return turns;
}

/** Clears the Widgets chat (Assistant conversations are deleted one by one). */
export function clearTurns(email: string): void {
  db().prepare("DELETE FROM turns WHERE user_email = ? AND session_id IS NULL").run(norm(email));
  publish(email, { type: "chat" });
}

/* ------------------------------------------------- assistant conversations */

export type ChatSession = { id: string; title: string; createdAt: number; updatedAt: number };
export const SESSION_TITLE_MAX = 80;
const SESSIONS_SHOWN = 200;
const SESSION_ID = /^[0-9a-f-]{36}$/;

const toSession = (r: Row): ChatSession => ({ id: s(r.id), title: s(r.title), createdAt: Number(r.created), updatedAt: Number(r.updated) });
export const cleanSessionTitle = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, SESSION_TITLE_MAX);

export function listSessions(email: string): ChatSession[] {
  return db()
    .prepare("SELECT * FROM chat_sessions WHERE user_email = ? ORDER BY updated DESC LIMIT ?")
    .all(norm(email), SESSIONS_SHOWN)
    .map(toSession);
}

/** The user's conversation with this id, or null (also for malformed ids and other people's). */
export function getChatSession(email: string, id: unknown): ChatSession | null {
  if (typeof id !== "string" || !SESSION_ID.test(id)) return null;
  const row = db().prepare("SELECT * FROM chat_sessions WHERE id = ? AND user_email = ?").get(id, norm(email));
  return row ? toSession(row) : null;
}

export function createSession(email: string, title: string): ChatSession {
  const id = randomUUID();
  const now = Date.now();
  const t = cleanSessionTitle(title) || "…";
  db().prepare("INSERT INTO chat_sessions (id, user_email, title, created, updated) VALUES (?, ?, ?, ?, ?)").run(id, norm(email), t, now, now);
  return { id, title: t, createdAt: now, updatedAt: now };
}

export function renameSession(email: string, id: string, title: string): boolean {
  const t = cleanSessionTitle(title);
  if (!t) return false;
  return Number(db().prepare("UPDATE chat_sessions SET title = ? WHERE id = ? AND user_email = ?").run(t, id, norm(email)).changes) > 0;
}

/** Deletes a conversation and its turns (commands already sent keep running). */
export function deleteSession(email: string, id: string): boolean {
  const key = norm(email);
  const gone = Number(db().prepare("DELETE FROM chat_sessions WHERE id = ? AND user_email = ?").run(id, key).changes) > 0;
  if (gone) db().prepare("DELETE FROM turns WHERE user_email = ? AND session_id = ?").run(key, id);
  publish(email, { type: "chat" });
  return gone;
}

/** The conversation a queued command belongs to (null = the Widgets chat). */
export function sessionOfCommand(email: string, commandId: string): string | null {
  const row = db().prepare("SELECT session_id FROM turns WHERE command_id = ? AND user_email = ?").get(commandId, norm(email));
  return row?.session_id == null ? null : s(row.session_id);
}
