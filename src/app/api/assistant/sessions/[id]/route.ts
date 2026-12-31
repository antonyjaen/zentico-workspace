// One Assistant conversation of the signed-in user.
// PATCH { title } → renames it. DELETE → deletes it and its messages.
import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { deleteSession, getChatSession, renameSession, SESSION_TITLE_MAX } from "@/lib/dashboard/store";
import { jsonError, NO_STORE, sameOrigin } from "@/lib/meetings/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const session = await getSession();
  if (!session) return jsonError("unauthorized", 401);
  if (!sameOrigin(req)) return jsonError("forbidden", 403);
  const conversation = getChatSession(session.email, (await params).id);
  if (!conversation) return jsonError("not_found", 404);
  let body: { title?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonError("invalid", 400);
  }
  if (typeof body.title !== "string" || body.title.length > SESSION_TITLE_MAX * 4) return jsonError("invalid", 400);
  if (!renameSession(session.email, conversation.id, body.title)) return jsonError("invalid", 400);
  return NextResponse.json({ session: getChatSession(session.email, conversation.id) }, { headers: NO_STORE });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const session = await getSession();
  if (!session) return jsonError("unauthorized", 401);
  if (!sameOrigin(req)) return jsonError("forbidden", 403);
  const conversation = getChatSession(session.email, (await params).id);
  if (!conversation) return jsonError("not_found", 404);
  deleteSession(session.email, conversation.id);
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
