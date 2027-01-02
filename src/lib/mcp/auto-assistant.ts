// The built-in assistant on by default for everyone in a domain whose admins set an organization
// MiniMax key (Settings → Administration → Assistant): the first time someone opens the workspace,
// an API key is made in their account with the admin key and the assistant acts through it, with
// nothing to set up. They can still switch: revoking "Built-in assistant (organization)" in
// Integrations or connecting their own bridge turns it off for good (assistant_optout); their own
// MiniMax key, when they save one, is used instead of the organization's. Server-only.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { orgHasAiKey } from "../admin/store";
import { createApiKeyFor, findAccount } from "../admin/stalwart";
import { adminConfigured } from "../admin/stalwart";
import { seal } from "../crypto";
import { isGated } from "../security/store";
import type { Session } from "../session";
import { assistantOptedOut, bridgeStatus, hostedAgentOf, removeHostedAgent, setAssistantOptOut, setHostedAgent } from "./agent";
import { activeTokenById, countUserTokens, insertToken } from "./db";
import { startHostedAgents } from "./hosted";
import { MAX_TOKENS_PER_USER, TOKEN_PREFIX } from "./tokens";

/** Name of the token it makes (shown in Integrations, where it can be revoked). */
export const AUTO_TOKEN_NAME = "Asistente integrado (organización)";

const HOSTED_CLIENT = "zentico-bridge/hosted";
const RECENT_BRIDGE_MS = 7 * 86_400_000;
const RETRY_MS = 10 * 60_000;

const g = globalThis as typeof globalThis & { __zwAutoAssistant?: Map<string, number> };
/** Per email: don't look again before this time (checked, or failed recently). */
const nextCheck = (g.__zwAutoAssistant ??= new Map());

/** Whether this person uses an agent of their own (a bridge seen in the last week). */
function hasOwnBridge(email: string): boolean {
  const b = bridgeStatus(email);
  return !!b.client && !b.client.startsWith(HOSTED_CLIENT) && (b.connected || (b.lastSeen ?? 0) > Date.now() - RECENT_BRIDGE_MS);
}

/** Turns the built-in assistant on for this person when their organization pays for it. Never throws. */
export async function ensureDefaultAssistant(session: Session): Promise<void> {
  const email = session.email.trim().toLowerCase();
  if ((nextCheck.get(email) ?? 0) > Date.now()) return;
  nextCheck.set(email, Date.now() + RETRY_MS);
  try {
    const domain = email.slice(email.lastIndexOf("@") + 1);
    if (!adminConfigured() || !orgHasAiKey(domain)) return;
    if (hostedAgentOf(email) || assistantOptedOut(email) || isGated(session.sub) || hasOwnBridge(email)) return;
    if (countUserTokens(session.sub) >= MAX_TOKENS_PER_USER) return;

    const account = await findAccount(domain, email);
    const key = await createApiKeyFor(account.id, `Zentico MCP: ${AUTO_TOKEN_NAME}`);
    const token = TOKEN_PREFIX + randomBytes(32).toString("base64url"); // never shown: only the server uses it
    const id = randomUUID();
    insertToken({
      id,
      userSub: session.sub,
      userEmail: email,
      userName: session.name,
      name: AUTO_TOKEN_NAME,
      scope: "write",
      tokenHash: createHash("sha256").update(token).digest("hex"),
      tokenPrefix: token.slice(0, TOKEN_PREFIX.length + 6),
      credentialSealed: await seal(key),
      expires: null,
    });
    setHostedAgent(email, id);
    startHostedAgents();
    console.log(`[assistant] turned on the built-in assistant for ${email} (organization key)`);
  } catch (e) {
    console.error(`[assistant] couldn't turn on the built-in assistant for ${email}:`, e instanceof Error ? e.message : e);
  }
}

/** A personal bridge connected: it takes over from the organization's assistant (which stays off). */
export function replaceAutoAssistant(email: string): void {
  try {
    const tokenId = hostedAgentOf(email);
    if (!tokenId || activeTokenById(tokenId)?.name !== AUTO_TOKEN_NAME) return;
    removeHostedAgent(email);
    setAssistantOptOut(email, true);
  } catch (e) {
    console.error("[assistant] replacing the built-in assistant failed:", e instanceof Error ? e.message : e);
  }
}
