// A design (.fig) for the framed OpenPencil editor (src/lib/design.ts):
//   GET  ?account=<id>  the file's bytes
//   PUT  ?account=<id>  body: the .fig the editor saved; replaces the file's content
// As the signed-in user, with their Drive rights; `account` names a drive shared with them.
import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { DESIGN_MEDIA_TYPE, designChanged, designKey, isDesignName, MAX_DESIGN_BYTES } from "@/lib/design";
import { DriveError, fetchBlob, getNode, ID, replaceContent, resolveAccount } from "@/lib/drive";
import { jsonError } from "@/lib/meetings/http";
import { isSameOrigin } from "@/lib/oidc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function designNode(req: NextRequest, id: string) {
  const accountParam = req.nextUrl.searchParams.get("account");
  if (!ID.test(id) || (accountParam && !ID.test(accountParam))) return null;
  const acc = await resolveAccount(accountParam || null).catch(() => null);
  if (!acc) return null;
  const node = await getNode(id, acc.id).catch(() => null);
  return node && !node.isFolder && isDesignName(node.name) ? { node, accountId: acc.id } : null;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getSession())) return jsonError("unauthorized", 401);
  const found = await designNode(req, (await params).id);
  if (!found) return jsonError("not_found", 404);
  if (!found.node.blobId) return new Response(new Uint8Array(0), { headers: { "Content-Type": DESIGN_MEDIA_TYPE, "Cache-Control": "no-store" } });
  const res = await fetchBlob(found.node);
  if (!res.ok || !res.body) return jsonError("unavailable", 502);
  return new Response(res.body, { headers: { "Content-Type": DESIGN_MEDIA_TYPE, "Cache-Control": "no-store" } });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return jsonError("forbidden", 403);
  if (!(await getSession())) return jsonError("unauthorized", 401);
  const found = await designNode(req, (await params).id);
  if (!found) return jsonError("not_found", 404);
  if (!found.node.rights.mayModifyContent) return jsonError("forbidden", 403);
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_DESIGN_BYTES) return jsonError("too_large", 413);
  const body = await req.arrayBuffer();
  if (body.byteLength > MAX_DESIGN_BYTES) return jsonError("too_large", 413);
  if (!body.byteLength) return jsonError("empty", 400);
  try {
    const next = await replaceContent(found.node.id, body, DESIGN_MEDIA_TYPE, found.accountId);
    designChanged(designKey(found.node.accountId, found.node.id), "editor");
    return NextResponse.json({ ok: true, modified: next.modified });
  } catch (e) {
    if (e instanceof DriveError) return jsonError(e.code ?? "failed", e.code === "forbidden" ? 403 : 502);
    throw e;
  }
}
