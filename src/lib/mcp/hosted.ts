// The built-in assistant: the workspace itself runs the queued commands (meetings, chat, dashboard)
// of users who turned it on, with their own MiniMax key (Settings → Integrations) or else the
// workspace's — nothing to install. It does what tools/zentico-bridge.mjs does in API mode (same prompts, tool loop and
// spoken-reply protocol, imported from that file), but calls the workspace tools in-process as the
// user's access token, the way /api/mcp does: write tools still wait for the user's confirmation.
// Server-only; one process owns the worker (like the command queue in agent.ts).
import { runWithSession } from "../auth";
import { unseal } from "../crypto";
import { connectedProviders } from "../connect/store";
import { env } from "../env";
import { bridgePayload } from "../meetings/claude-commands";
import { isGated } from "../security/store";
import {
  applyBridgeEvent,
  bridgeConnected,
  bridgeSeen,
  claimQueued,
  hasAnyModelKey,
  hostedAgents,
  modelKeyOf,
  onWake,
  PROGRESS_MAX,
  removeHostedAgent,
  RESULT_MAX,
  statusesOf,
  type CommandRow,
} from "./agent";
import { activeTokenById, writeAudit, type TokenRow } from "./db";
import { listExtTools } from "./ext-tools";
import { noteUse, ReauthError, sessionForToken } from "./tokens";
import { listTools, runTool } from "./tools";
import { isAdmin } from "../security/store";
import { anyOrgAiKey, orgAiKey, orgHasAiKey, recordAiUsage, type UsageSource } from "../admin/store";

const BASE_URL = "https://api.minimax.io/anthropic";
const MODEL = () => process.env.HOSTED_AGENT_MODEL?.trim() || "MiniMax-M3";
const workspaceKey = () => process.env.MINIMAX_API_KEY?.trim() ?? "";
/** Reported like a bridge ("zentico-bridge/<v> <family> (<host>)"): the status shows "MiniMax on Zentico". */
const CLIENT = "zentico-bridge/hosted minimax (Zentico)";

const TICK_MS = 1500;
const SEEN_MS = 15_000;
const MAX_STEPS = 20;
const TOOL_TIMEOUT_MS = 180_000;
const RUN_TIMEOUT_MS = 15 * 60_000;
/** The bridge's default API-mode tools (DEFAULT_API_TOOLS in tools/zentico-bridge.mjs). */
const TOOL_PREFIXES = ["whoami", "mail_", "calendar_", "contacts_", "directory_", "drive_", "docs_", "design_", "chat_", "tasks_", "meet", "whiteboard_", "media_"];

export const MINIMAX_BASE_URL = BASE_URL;

export type KeyCheck = "ok" | "invalid" | "rejected" | "unreachable";

/** Proves MiniMax accepts a key with one tiny request. Never logs the key. */
export async function checkMiniMaxKey(key: string): Promise<KeyCheck> {
  if (key.length < 20 || key.length > 600 || /\s/.test(key)) return "invalid";
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL(), max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch {
    return "unreachable";
  }
  if (res.ok) return "ok";
  if (res.status === 401 || res.status === 403) return "rejected";
  console.error("[hosted] checking a MiniMax key answered", res.status);
  return res.status >= 500 ? "unreachable" : "rejected";
}

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/**
 * Whether the user's organization pays for the assistant: a key set by its admins in Settings →
 * Administration, or else the server's MINIMAX_API_KEY. Without an email, only the server's key.
 */
export const workspaceKeyAvailable = (email?: string) => workspaceKey() !== "" || (!!email && orgHasAiKey(domainOf(email)));

/** Whether this user can turn on the built-in assistant: the organization's key, or one of their own. */
export const hostedAvailable = (email?: string) => workspaceKeyAvailable(email) || (!!email && modelKeyOf(email) !== null);

/** The key a user's commands run with: their own when they saved one, else their organization's, else the server's. */
export async function apiKeyFor(email: string): Promise<{ key: string; source: UsageSource }> {
  const own = modelKeyOf(email);
  if (own) {
    const key = await unseal<string>(own.sealed);
    if (key) return { key, source: "own" };
  }
  return { key: (await orgAiKey(domainOf(email))) ?? workspaceKey(), source: "org" };
}

type ToolDef = { name: string; description?: string; inputSchema?: unknown };
type Mcp = {
  init(signal?: AbortSignal): Promise<void>;
  listTools(signal?: AbortSignal): Promise<ToolDef[]>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; isError: boolean }>;
};
type Bridge = {
  makeContext(c: unknown, dir: string, config: unknown): { prompt: string; system: string };
  pickTools(tools: ToolDef[], prefixes: string[]): ToolDef[];
  splitSpoken(result: string, opts: { fallback?: boolean }): { result: string; spoken: string };
  anthropicLoop(o: {
    base: string;
    key: string;
    model: string;
    system: string;
    prompt: string;
    tools: ToolDef[];
    mcp: Mcp;
    maxSteps: number;
    toolTimeoutMs: number;
    signal: AbortSignal;
    progress: (text: string) => void;
    onUsage?: (usage: Record<string, unknown>) => void;
  }): Promise<string>;
};

/** The bridge's runners, without starting the bridge itself (its main() is skipped with this variable). */
async function loadBridge(): Promise<Bridge> {
  process.env.ZENTICO_BRIDGE_NO_MAIN = "1";
  // @ts-expect-error -- plain JS module without type declarations; the shape is typed by Bridge.
  return (await import("../../../tools/zentico-bridge.mjs")) as Bridge;
}

/** The workspace MCP server in-process, as the token's user (mirrors app/api/mcp/route.ts). */
function localMcp(row: TokenRow, commandId: string): Mcp {
  return {
    async init() {},
    async listTools() {
      const ext = await listExtTools(row.userSub, row.scope).catch(() => []);
      return [...listTools(row.scope, connectedProviders(row.userSub), isAdmin(row.userEmail)), ...ext] as ToolDef[];
    },
    async callTool(name, args) {
      let text: string;
      let ok = false;
      try {
        noteUse(row.id);
        const session = await sessionForToken(row);
        const outcome = await runWithSession(session, () =>
          runTool(name, args, { session, scope: row.scope, tokenName: row.name, tokenExpires: row.expires, tokenId: row.id, commandId }),
        );
        ok = outcome.ok;
        text = outcome.ok ? JSON.stringify(outcome.value ?? null) : outcome.error;
      } catch (e) {
        text = e instanceof ReauthError || e instanceof Error ? e.message : "Unexpected server error";
      }
      try {
        writeAudit({ tokenId: row.id, userSub: row.userSub, tool: name, ok, error: ok ? null : text });
      } catch (e) {
        console.error("[hosted] audit write failed:", e instanceof Error ? e.message : e);
      }
      return { text, isError: !ok };
    },
  };
}

/** Runs one claimed command to the end and reports it like a bridge would. */
async function runCommand(c: CommandRow, row: TokenRow): Promise<void> {
  const email = c.userEmail;
  const bridge = await loadBridge();
  const payload = bridgePayload(c, env.appUrl) as { source: string };
  if (applyBridgeEvent(c.id, email, { type: "started" }) === "cancelled") return;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("timeout")), RUN_TIMEOUT_MS);
  // Cancel in the call / chat: stop the model request in flight.
  const watch = setInterval(() => {
    if (statusesOf(email, [c.id]).get(c.id) === "cancelled") abort.abort(new Error("cancelled"));
  }, 2000);
  // Every tool call is a step the dashboard shows; only the model's running text is throttled.
  let lastNote = 0;
  const progress = (text: string) => {
    const t = text.replace(/\s+/g, " ").trim().slice(0, PROGRESS_MAX);
    if (!t) return;
    const tool = /^Using\s/.test(t);
    if (!tool && Date.now() - lastNote < 1000) return;
    if (!tool) lastNote = Date.now();
    applyBridgeEvent(c.id, email, { type: "progress", text: t });
  };

  try {
    const ctx = bridge.makeContext(payload, "", { mcpUrl: "", token: "" });
    const mcp = localMcp(row, c.id);
    const prefixes =
      payload.source === "assist" ? ["meeting_"] : payload.source === "dashboard" ? [...TOOL_PREFIXES, "ui_", "dashboard_", "admin_"] : TOOL_PREFIXES;
    const tools = bridge.pickTools(await mcp.listTools(), prefixes);
    const { key, source } = await apiKeyFor(email);
    if (!key) {
      applyBridgeEvent(c.id, email, { type: "failed", error: "No MiniMax API key: add yours in Settings → Integrations." });
      return;
    }
    const model = MODEL();
    const text = await bridge.anthropicLoop({
      base: BASE_URL,
      key,
      model,
      system: ctx.system,
      prompt: ctx.prompt,
      tools,
      mcp,
      maxSteps: MAX_STEPS,
      toolTimeoutMs: TOOL_TIMEOUT_MS,
      signal: abort.signal,
      progress,
      onUsage: (u) => {
        try {
          const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
          recordAiUsage({
            email,
            source,
            model,
            input: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens),
            output: n(u.output_tokens),
          });
        } catch (e) {
          console.error("[hosted] recording usage failed:", e instanceof Error ? e.message : e);
        }
      },
    });
    if (!text) {
      applyBridgeEvent(c.id, email, { type: "failed", error: "The assistant gave no answer." });
      return;
    }
    const out = bridge.splitSpoken(text, { fallback: payload.source === "voice" || payload.source === "typed" });
    applyBridgeEvent(c.id, email, { type: "done", result: out.result.slice(0, RESULT_MAX), ...(out.spoken ? { spoken: out.spoken } : {}) });
  } catch (e) {
    if (abort.signal.reason instanceof Error && abort.signal.reason.message === "cancelled") return;
    const timedOut = abort.signal.reason instanceof Error && abort.signal.reason.message === "timeout";
    // Only the message: the request carried the workspace's API key header.
    const why = timedOut ? `Timed out after ${RUN_TIMEOUT_MS / 60_000} minutes.` : String(e instanceof Error ? e.message : e).slice(0, 500);
    console.error(`[hosted] command ${c.id} failed: ${why}`);
    applyBridgeEvent(c.id, email, { type: "failed", error: why });
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
  }
}

/* ------------------------------------------------------------------ worker */

type Worker = { email: string; tokenId: string; busy: boolean; stop: () => void };

const g = globalThis as typeof globalThis & { __zwHosted?: { workers: Map<string, Worker>; timer: ReturnType<typeof setInterval> | null } };
const state = (g.__zwHosted ??= { workers: new Map(), timer: null });

/** The token a user's built-in assistant acts through, while it is still valid. */
function liveToken(tokenId: string): TokenRow | null {
  const row = activeTokenById(tokenId);
  return row && !row.needsReauth && row.scope === "write" && !isGated(row.userSub) ? row : null;
}

function pump(w: Worker) {
  if (w.busy) return;
  const row = liveToken(w.tokenId);
  if (!row) return;
  const claimed = claimQueued(w.email, row.id);
  if (!claimed.length) return;
  w.busy = true;
  void (async () => {
    for (const c of claimed) {
      try {
        await runCommand(c, row);
      } catch (e) {
        console.error("[hosted] run:", e instanceof Error ? e.message : e);
        applyBridgeEvent(c.id, c.userEmail, { type: "failed", error: "The assistant hit an unexpected error." });
      }
    }
    w.busy = false;
    pump(w);
  })();
}

/** Starts or stops workers to match the users who have the built-in assistant on. */
function sync() {
  const wanted = new Map<string, string>();
  for (const h of hostedAgents()) {
    // A revoked, expired or read-only token turns the built-in assistant off.
    if (!activeTokenById(h.tokenId)) removeHostedAgent(h.email);
    // Without any key to run with, it waits (a key saved later starts it).
    else if (hostedAvailable(h.email)) wanted.set(h.email, h.tokenId);
  }
  for (const [email, w] of state.workers) {
    if (wanted.get(email) !== w.tokenId) {
      w.stop();
      state.workers.delete(email);
    }
  }
  for (const [email, tokenId] of wanted) {
    if (state.workers.has(email)) continue;
    const disconnect = bridgeConnected(email, tokenId, CLIENT);
    const w: Worker = { email, tokenId, busy: false, stop: () => {} };
    const unsubscribe = onWake(email, () => setTimeout(() => pump(w), 0));
    w.stop = () => {
      unsubscribe();
      disconnect();
    };
    state.workers.set(email, w);
  }
}

/** Server start (instrumentation.ts) and after a user turns it on or saves a key: runs the workers. */
export function startHostedAgents(): void {
  if (!workspaceKeyAvailable() && !hasAnyModelKey() && !anyOrgAiKey()) return;
  sync();
  if (state.timer) return;
  let lastSeen = Date.now();
  state.timer = setInterval(() => {
    try {
      sync();
      for (const w of state.workers.values()) pump(w);
      if (Date.now() - lastSeen > SEEN_MS) {
        lastSeen = Date.now();
        for (const w of state.workers.values()) bridgeSeen(w.email);
      }
    } catch (e) {
      console.error("[hosted] tick:", e instanceof Error ? e.message : e);
    }
  }, TICK_MS);
}
