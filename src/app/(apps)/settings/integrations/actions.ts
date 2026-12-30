"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { requireSession } from "@/lib/auth";
import { seal, unseal } from "@/lib/crypto";
import { removeModelKey, setHostedAgent, setModelKey } from "@/lib/mcp/agent";
import { userTokens } from "@/lib/mcp/db";
import { hostedAvailable, MINIMAX_BASE_URL, startHostedAgents } from "@/lib/mcp/hosted";
import { createToken, type KeyAuth, MAX_EXPIRY_DAYS, reauthorizeToken, revokeToken, TokenError } from "@/lib/mcp/tokens";
import { revokeGrant } from "@/lib/oidc";
import { MCP_SETUP_COOKIE, type McpSetup, type Session } from "@/lib/session";

type KeyError = "authorize" | "not_allowed" | "key_quota";
export type CreateResult =
  | { ok: true; id: string; token: string }
  | { ok: false; error: "invalid_name" | "invalid_expiry" | "too_many" | KeyError | "failed" };
export type ReauthorizeResult = { ok: boolean; error?: KeyError | "failed" };

const ID = /^[0-9a-f-]{36}$/;
const KEY_ERRORS: readonly string[] = ["authorize", "not_allowed", "key_quota"];

/**
 * How to authenticate creating the token's Stalwart API key: the MCP setup authorization when the
 * user just completed it (/api/auth/login?mcp=1), otherwise the web session's own access token —
 * which only works when it carries Stalwart's "security" scope (else the client is sent through
 * the setup authorization and retries).
 */
async function keyAuth(session: Session): Promise<{ auth: KeyAuth; done: () => Promise<void> }> {
  const jar = await cookies();
  const setup = await unseal<McpSetup>(jar.get(MCP_SETUP_COOKIE)?.value);
  if (setup && setup.sub === session.sub && setup.expiresAt > Date.now()) {
    return {
      auth: { accessToken: setup.accessToken, setup: true },
      // Single use: drop the cookie and revoke that grant once the key exists.
      done: async () => {
        jar.delete(MCP_SETUP_COOKIE);
        await revokeGrant(setup.accessToken);
      },
    };
  }
  return { auth: { accessToken: session.accessToken, setup: false }, done: async () => undefined };
}

export async function createTokenAction(input: { name: unknown; scope: unknown; expiresInDays: unknown }): Promise<CreateResult> {
  const session = await requireSession();
  const name = typeof input.name === "string" ? input.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) : "";
  if (!name) return { ok: false, error: "invalid_name" };
  const scope = input.scope === "write" ? "write" : "read";
  let expiresInDays: number | null = null;
  if (input.expiresInDays != null && input.expiresInDays !== "" && input.expiresInDays !== 0) {
    const n = Number(input.expiresInDays);
    if (!Number.isInteger(n) || n < 1 || n > MAX_EXPIRY_DAYS) return { ok: false, error: "invalid_expiry" };
    expiresInDays = n;
  }
  const { auth, done } = await keyAuth(session);
  try {
    const { id, token } = await createToken(session, { name, scope, expiresInDays }, auth);
    await done();
    revalidatePath("/settings/integrations");
    return { ok: true, id, token };
  } catch (e) {
    if (e instanceof TokenError && (e.message === "too_many" || e.message === "invalid_expiry" || KEY_ERRORS.includes(e.message))) {
      return { ok: false, error: e.message as "too_many" | "invalid_expiry" | KeyError };
    }
    console.error("[mcp] create token failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: "failed" };
  }
}

export async function revokeTokenAction(id: unknown): Promise<{ ok: boolean }> {
  const session = await requireSession();
  if (typeof id !== "string" || !ID.test(id)) return { ok: false };
  const ok = await revokeToken(id, session.sub);
  revalidatePath("/settings/integrations");
  return { ok };
}

/** Moves a token onto a fresh Stalwart API key (also migrates tokens still on a refresh token). */
export async function reauthorizeTokenAction(id: unknown): Promise<ReauthorizeResult> {
  const session = await requireSession();
  if (typeof id !== "string" || !ID.test(id)) return { ok: false };
  const { auth, done } = await keyAuth(session);
  try {
    const ok = await reauthorizeToken(id, session.sub, auth);
    if (ok) await done();
    revalidatePath("/settings/integrations");
    return { ok };
  } catch (e) {
    if (e instanceof TokenError && KEY_ERRORS.includes(e.message)) return { ok: false, error: e.message as KeyError };
    console.error("[mcp] reauthorize failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: "failed" };
  }
}

/** Turns on the built-in assistant (MiniMax, run by the workspace) acting through one of the user's tokens. */
export async function enableHostedAction(id: unknown): Promise<{ ok: boolean }> {
  const session = await requireSession();
  if (typeof id !== "string" || !ID.test(id) || !hostedAvailable(session.email)) return { ok: false };
  const row = userTokens(session.sub).find((t) => t.id === id);
  if (!row || row.scope !== "write") return { ok: false };
  setHostedAgent(session.email, row.id);
  startHostedAgents();
  revalidatePath("/settings/integrations");
  return { ok: true };
}

export type ModelKeyResult = { ok: true; hint: string } | { ok: false; error: "invalid" | "rejected" | "unreachable" };

/**
 * Saves the user's own MiniMax API key for the built-in assistant, after one tiny request proves
 * MiniMax accepts it. Stored sealed; only its last characters are ever shown back.
 */
export async function saveModelKeyAction(raw: unknown): Promise<ModelKeyResult> {
  const session = await requireSession();
  const key = typeof raw === "string" ? raw.trim() : "";
  if (key.length < 20 || key.length > 600 || /\s/.test(key)) return { ok: false, error: "invalid" };
  let res: Response;
  try {
    res = await fetch(`${MINIMAX_BASE_URL}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: process.env.HOSTED_AGENT_MODEL?.trim() || "MiniMax-M3", max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch {
    return { ok: false, error: "unreachable" };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, error: "rejected" };
  if (!res.ok) {
    // Never log the key; the status says enough.
    console.error("[hosted] checking a user's MiniMax key answered", res.status);
    if (res.status >= 500) return { ok: false, error: "unreachable" };
    return { ok: false, error: "rejected" };
  }
  const hint = key.slice(-4);
  setModelKey(session.email, "minimax", await seal(key), hint);
  startHostedAgents();
  revalidatePath("/settings/integrations");
  return { ok: true, hint };
}

export async function removeModelKeyAction(): Promise<{ ok: boolean }> {
  const session = await requireSession();
  removeModelKey(session.email);
  revalidatePath("/settings/integrations");
  return { ok: true };
}
