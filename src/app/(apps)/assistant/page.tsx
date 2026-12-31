// /assistant: chat with the user's agent over the whole workspace, answering with generative UI.
// ?c=<id> opens one of their conversations; without it, a new one starts with the first message.
// Runs through the built-in assistant (the user's own MiniMax key or the workspace's) or their bridge.
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { chatState } from "@/lib/dashboard/chat";
import { getChatSession, listSessions } from "@/lib/dashboard/store";
import { agentNameFor } from "@/lib/mcp/agent";
import { AssistantChat } from "./AssistantChat";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("assistant");
  return { title: t("title") };
}

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ c?: string | string[] }> }) {
  const session = await requireSession();
  const { c } = await searchParams;
  const conversation = c ? getChatSession(session.email, c) : null;
  if (c && !conversation) redirect("/assistant");
  const state = chatState(session, conversation?.id ?? null);
  // A new conversation starts empty (chatState without a session is the Widgets chat).
  const initial = conversation ? state : { ...state, turns: [], confirmations: [] };
  return (
    <AssistantChat
      initial={initial}
      sessions={listSessions(session.email)}
      current={conversation?.id ?? null}
      ready={state.hasWriteToken}
      agentName={agentNameFor(session.email, await getLocale())}
    />
  );
}
