// SSE for an open design editor: `event: changed` data: { by: "agent" | "editor", at } whenever the
// file is rewritten elsewhere (an agent's design_* tool, or someone else's editor saving), so the
// frame reloads it. ?file=<id>&account=<id>; the file is read as the signed-in user first.
import type { NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { designKey, isDesignName, onDesignChange } from "@/lib/design";
import { getNode, ID, resolveAccount } from "@/lib/drive";
import { jsonError } from "@/lib/meetings/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  if (!(await getSession())) return jsonError("unauthorized", 401);
  const file = req.nextUrl.searchParams.get("file") ?? "";
  const accountParam = req.nextUrl.searchParams.get("account");
  if (!ID.test(file) || (accountParam && !ID.test(accountParam))) return jsonError("not_found", 404);
  const acc = await resolveAccount(accountParam || null).catch(() => null);
  const node = acc ? await getNode(file, acc.id).catch(() => null) : null;
  if (!node || node.isFolder || !isDesignName(node.name)) return jsonError("not_found", 404);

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
      const off = onDesignChange(designKey(node.accountId, node.id), (c) => send(`event: changed\ndata: ${JSON.stringify(c)}\n\n`));
      const ping = setInterval(() => send(": ping\n\n"), 20_000);
      function stop() {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        off();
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
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
