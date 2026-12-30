// /assistant: chat with the user's agent over the whole workspace, answering with generative UI.
// Runs through the built-in assistant (the user's own MiniMax key or the workspace's) or their bridge.
import { getLocale, getTranslations } from "next-intl/server";
import { requireSession } from "@/lib/auth";
import { chatState } from "@/lib/dashboard/chat";
import { agentNameFor } from "@/lib/mcp/agent";
import { AssistantChat } from "./AssistantChat";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("assistant");
  return { title: t("title") };
}

export default async function AssistantPage() {
  const session = await requireSession();
  const chat = chatState(session);
  return <AssistantChat initial={chat} ready={chat.hasWriteToken} agentName={agentNameFor(session.email, await getLocale())} />;
}
