// Live editing channel of an open Collabora editor (see src/lib/docs/live.ts).
//   GET  ?file=<id>&lang=<editor language>  SSE: `event: step` data: { id, type: "uno", steps } | { id, type: "save" }
//   POST { id, ok, result?, error? }        the tab's answer to one step
// Both act as the signed-in user: steps come only from that user's own agent (docs_live_* tools).
import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { registerEditor, settleRequest, type LiveRequest } from "@/lib/docs/live";
import { getNode, ID, resolveAccount } from "@/lib/drive";
import { jsonError } from "@/lib/meetings/http";
import { isSameOrigin } from "@/lib/oidc";
import { docKind } from "@/lib/wopi";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PING_MS = 20_000;
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return jsonError("unauthorized", 401);
  const fileId = req.nextUrl.searchParams.get("file") ?? "";
  const langParam = req.nextUrl.searchParams.get("lang") ?? "";
  const accountParam = req.nextUrl.searchParams.get("account");
  // A document shared with the user lives in the sharer's account; null = the user's own drive.
  let accountId: string | null = null;
  if (accountParam) {
    const acc = ID.test(accountParam) ? await resolveAccount(accountParam).catch(() => null) : null;
    if (!acc) return jsonError("not_found", 404);
    if (!acc.isPrimary) accountId = acc.id;
  }
  // The node is read as the user: an id they can't open never gets a channel.
  const node = await getNode(fileId, accountId).catch(() => null);
  const kind = node && !node.isFolder ? docKind(node.name) : null;
  if (!node || !kind) return jsonError("not_found", 404);
  const lang = LANG.test(langParam) ? langParam : "en";

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          stop();
        }
      };
      const unregister = registerEditor({
        email: session.email,
        fileId: node.id,
        accountId,
        name: node.name,
        kind,
        lang,
        send: (step: LiveRequest & { id: string }) => {
          if (closed) throw new Error("closed");
          send(`event: step\ndata: ${JSON.stringify(step)}\n\n`);
        },
      });
      const ping = setInterval(() => send(": ping\n\n"), PING_MS);
      function stop() {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        unregister();
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
      cleanup = stop;
      req.signal.addEventListener("abort", stop);
      send("retry: 3000\n\n");
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return jsonError("forbidden", 403);
  const session = await getSession();
  if (!session) return jsonError("unauthorized", 401);
  const b = (await req.json().catch(() => null)) as { id?: unknown; ok?: unknown; result?: unknown; error?: unknown } | null;
  if (!b || typeof b.id !== "string" || b.id.length > 64 || typeof b.ok !== "boolean") return jsonError("bad_request", 400);
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 500) : undefined);
  const settled = settleRequest(
    session.email,
    b.id,
    b.ok ? { ok: true, result: text(b.result) } : { ok: false, error: text(b.error) || "The editor reported an error" },
  );
  return NextResponse.json({ ok: settled });
}
