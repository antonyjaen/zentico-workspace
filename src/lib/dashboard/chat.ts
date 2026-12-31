// Snapshot of the Dashboard's Claude chat for the UI (turns, pending confirmations, bridge). Server-only.
import type { ChatState } from "@/app/(apps)/widgets/model";
import { DASHBOARD_ROOM } from "@/app/(apps)/meet/shared";
import { hasWriteToken } from "../meetings/claude-commands";
import { bridgeStatus, pendingConfirmations } from "../mcp/agent";
import type { Session } from "../session";
import { listTurns } from "./store";

/** sessionId: an Assistant conversation (already checked to be the user's); null = the Widgets chat. */
export function chatState(session: Session, sessionId: string | null = null): ChatState {
  const bridge = bridgeStatus(session.email);
  return {
    turns: listTurns(session.email, undefined, sessionId),
    confirmations: pendingConfirmations(session.email, DASHBOARD_ROOM).map((c) => ({
      id: c.id,
      commandId: c.commandId,
      tool: c.tool,
      summary: c.summary,
      expiresAt: c.expiresAt,
    })),
    bridge: { connected: bridge.connected, lastSeen: bridge.lastSeen },
    hasWriteToken: hasWriteToken(session.sub),
  };
}
