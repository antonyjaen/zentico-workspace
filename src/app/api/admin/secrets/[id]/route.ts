// POST → { label, secret }: reveals a temporary password made by the agent's admin tools, once,
// to the admin who asked for it (then it is gone). 404 when unknown, expired or already shown.
import { NextResponse, type NextRequest } from "next/server";
import { revealSecret } from "@/lib/admin/store";
import { getSession } from "@/lib/auth";
import { jsonError, NO_STORE, sameOrigin } from "@/lib/meetings/http";
import { isAdmin } from "@/lib/security/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return jsonError("unauthorized", 401);
  if (!sameOrigin(req)) return jsonError("forbidden", 403);
  if (!isAdmin(session.email)) return jsonError("forbidden", 403);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return jsonError("not_found", 404);
  const found = await revealSecret(session.email, id);
  if (!found) return jsonError("not_found", 404);
  return NextResponse.json(found, { headers: NO_STORE });
}
