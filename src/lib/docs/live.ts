// Live editing of open office documents: a user's own agent changes a document they have open in
// Docs while everyone in it watches. The editor tab keeps an SSE stream open (/api/docs/live); MCP
// tools (docs_live_*) send it steps, the tab runs them in Collabora over postMessage
// (Send_UNO_Command, Action_Save) and posts the outcome back. Collabora shares the change with
// every co-editor as if the user had typed it.
//
// In memory, keyed by the signed-in user's email: a step only ever reaches that user's own editor
// tabs, never someone else's. Single instance, like the rest of the live features.
import { randomUUID } from "node:crypto";

export type LiveKind = "text" | "spreadsheet" | "presentation";

/** One Collabora command: `.uno:<Name>` plus its typed arguments. */
export type UnoStep = { command: string; args?: Record<string, { type: string; value: unknown }> };

export type LiveRequest = { type: "uno"; steps: UnoStep[] } | { type: "save" };

export type LiveResult = { ok: true; result?: string } | { ok: false; error: string };

type Client = {
  id: string;
  email: string;
  fileId: string;
  name: string;
  kind: LiveKind;
  lang: string;
  since: number;
  send: (req: LiveRequest & { id: string }) => void;
};

type Pending = { email: string; resolve: (r: LiveResult) => void; timer: ReturnType<typeof setTimeout> };

const clients = new Map<string, Client>();
const pending = new Map<string, Pending>();

const key = (email: string) => email.toLowerCase();

/** Registers an open editor tab; returns the function that removes it. */
export function registerEditor(c: Omit<Client, "id" | "since">): () => void {
  const id = randomUUID();
  clients.set(id, { ...c, email: key(c.email), id, since: Date.now() });
  return () => {
    clients.delete(id);
  };
}

/** Documents the user has open right now (one entry per file, newest tab first). */
export function openDocuments(email: string) {
  const out = new Map<string, { fileId: string; name: string; kind: LiveKind; editorLanguage: string; tabs: number; openSince: string }>();
  for (const c of [...clients.values()].sort((a, b) => b.since - a.since)) {
    if (c.email !== key(email)) continue;
    const seen = out.get(c.fileId);
    if (seen) seen.tabs++;
    else out.set(c.fileId, { fileId: c.fileId, name: c.name, kind: c.kind, editorLanguage: c.lang, tabs: 1, openSince: new Date(c.since).toISOString() });
  }
  return [...out.values()];
}

/** The most recently opened tab of this file for this user, or null. */
export function editorFor(email: string, fileId: string): Pick<Client, "kind" | "lang" | "name"> | null {
  let best: Client | null = null;
  for (const c of clients.values()) if (c.email === key(email) && c.fileId === fileId && (!best || c.since > best.since)) best = c;
  return best && { kind: best.kind, lang: best.lang, name: best.name };
}

/** Sends a request to the user's newest tab of the file and waits for its answer. */
export function sendToEditor(email: string, fileId: string, req: LiveRequest, timeoutMs = 20_000): Promise<LiveResult> {
  let target: Client | null = null;
  for (const c of clients.values()) if (c.email === key(email) && c.fileId === fileId && (!target || c.since > target.since)) target = c;
  if (!target) return Promise.resolve({ ok: false, error: "not_open" });
  const id = randomUUID();
  return new Promise<LiveResult>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, error: "The editor tab didn't answer in time (is it still open?)" });
    }, timeoutMs);
    pending.set(id, { email: key(email), resolve, timer });
    try {
      target!.send({ ...req, id });
    } catch {
      clearTimeout(timer);
      pending.delete(id);
      resolve({ ok: false, error: "Could not reach the editor tab" });
    }
  });
}

/** Called with a tab's answer; ignored unless it comes from the same user the request went to. */
export function settleRequest(email: string, id: string, result: LiveResult): boolean {
  const p = pending.get(id);
  if (!p || p.email !== key(email)) return false;
  clearTimeout(p.timer);
  pending.delete(id);
  p.resolve(result);
  return true;
}
