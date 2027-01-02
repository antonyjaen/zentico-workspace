// Loads the live transcription model while someone has the meeting assistant open, so their first
// push-to-talk command doesn't wait ~20 s for the Whisper server to load it. Fire and forget.
import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { jsonError, NO_STORE, sameOrigin } from "@/lib/meetings/http";
import { warmLiveModel } from "@/lib/meetings/transcribe";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return jsonError("forbidden", 403);
  if (!(await getSession())) return jsonError("unauthorized", 401);
  void warmLiveModel();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
