// Designs (.fig) edited with OpenPencil (https://github.com/open-pencil/open-pencil): the browser
// editor runs on its own origin (OPENPENCIL_URL, deploy/openpencil) and the workspace frames it,
// handing it the Drive file and keeping each save (@open-pencil/embed). The agent's design_* tools
// run OpenPencil's editor tools headless on the file through the internal engine
// (OPENPENCIL_ENGINE_URL); open editors hear the change and reload it. Server-only.

export const DESIGN_EXT = "fig";
export const DESIGN_MEDIA_TYPE = "application/x-figma";
export const MAX_DESIGN_BYTES = 50 * 1024 * 1024;

export const isDesignName = (name: string) => name.toLowerCase().endsWith(`.${DESIGN_EXT}`);

/** The editor's public origin, e.g. https://design.example.com, or null when not configured. */
export function editorUrl(): string | null {
  const v = process.env.OPENPENCIL_URL?.trim();
  if (!v) return null;
  try {
    return new URL(v).origin;
  } catch {
    return null;
  }
}

const engineUrl = () => process.env.OPENPENCIL_ENGINE_URL?.trim().replace(/\/+$/, "") || null;

export class EngineError extends Error {}

async function engine(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const base = engineUrl();
  if (!base) throw new EngineError("Design tools need the OpenPencil engine (OPENPENCIL_ENGINE_URL is not set)");
  const token = process.env.OPENPENCIL_ENGINE_TOKEN?.trim();
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(150_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new EngineError(typeof body.error === "string" ? body.error : `OpenPencil engine answered ${res.status}`);
  return body;
}

export type EngineTool = { name: string; effect: "read" | "write"; description?: string };

let toolCache: { at: number; tools: EngineTool[] } | null = null;

/** OpenPencil's editor tools (name, description, input schema), cached for an hour. */
export async function engineTools(): Promise<EngineTool[]> {
  if (toolCache && Date.now() - toolCache.at < 3_600_000) return toolCache.tools;
  const body = await engine("/tools");
  const raw = Array.isArray(body) ? body : Array.isArray(body.tools) ? body.tools : [];
  const tools = (raw as Record<string, unknown>[])
    .filter((t) => typeof t?.name === "string")
    .map((t) => ({
      name: String(t.name),
      effect: t.effect === "read" ? ("read" as const) : ("write" as const),
      description: typeof t.description === "string" ? t.description : undefined,
    }));
  toolCache = { at: Date.now(), tools };
  return tools;
}

/** One tool with its input schema (`tool describe`). */
export async function engineTool(name: string): Promise<Record<string, unknown>> {
  return engine(`/tools/${encodeURIComponent(name)}`);
}

/** Runs one OpenPencil tool on a design (empty bytes = a new document); returns the result and the changed file. */
export async function runEngineTool(
  tool: string,
  args: Record<string, unknown>,
  file: Uint8Array,
  write = true,
): Promise<{ result: unknown; file: Uint8Array | null }> {
  const body = await engine(`/call?tool=${encodeURIComponent(tool)}${write ? "&write=1" : ""}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream", "x-tool-args": JSON.stringify(args) },
    body: file.byteLength ? Buffer.from(file) : undefined,
  });
  const out = typeof body.file === "string" && body.file ? new Uint8Array(Buffer.from(body.file, "base64")) : null;
  return { result: body.result, file: out };
}

/* ----------------------------------------------------- change notices */

type Listener = (change: { by: "agent" | "editor"; at: number }) => void;
const g = globalThis as typeof globalThis & { __zwDesignListeners?: Map<string, Set<Listener>> };
const listeners = (g.__zwDesignListeners ??= new Map());

/** Key of a file across users: its account (null = the owner's own drive as seen by them) is resolved by callers. */
export const designKey = (accountId: string, fileId: string) => `${accountId}/${fileId}`;

/** Open editors of this file (anyone's) hear about a change made elsewhere and reload it. */
export function designChanged(key: string, by: "agent" | "editor") {
  for (const l of listeners.get(key) ?? []) {
    try {
      l({ by, at: Date.now() });
    } catch {
      // A closed stream; its cleanup removes it.
    }
  }
}

export function onDesignChange(key: string, l: Listener): () => void {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(l);
  return () => {
    set!.delete(l);
    if (!set!.size) listeners.delete(key);
  };
}
