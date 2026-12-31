// The signed-in user's Assistant conversations. GET → { sessions } (most recent first).
// Conversations are started by the first message (POST /api/dashboard/chat without `session`).
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { listSessions } from "@/lib/dashboard/store";
import { jsonError, NO_STORE } from "@/lib/meetings/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const session = await getSession();
  if (!session) return jsonError("unauthorized", 401);
  return NextResponse.json({ sessions: listSessions(session.email) }, { headers: NO_STORE });
}
