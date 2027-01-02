// Assistant attachments: a file or photo the user adds to a message, streamed into their Drive
// (Asistente/Adjuntos). The message then carries a "📎 <name> (drive:<id>)" line the agent can
// read with the drive tools or hand to the media tools as a reference.
// POST ?name=<file name>, body = the bytes, Content-Type = the file's type.
import { NextResponse, type NextRequest } from "next/server";
import { guessType } from "@/app/(apps)/drive/shared";
import { assistantFolder } from "@/lib/assistant/files";
import { getSession } from "@/lib/auth";
import { createFile, DriveError, MIME, uniqueName, uploadStream, validName } from "@/lib/drive";
import { sameOrigin } from "@/lib/meetings/http";

export const dynamic = "force-dynamic";

const MAX_BYTES = 50 * 1024 * 1024;

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!(await getSession())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const name = validName(req.nextUrl.searchParams.get("name"));
  if (!name) return NextResponse.json({ error: "invalid_name" }, { status: 400 });
  const lengthHeader = req.headers.get("content-length");
  const declared = lengthHeader && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : null;
  if (declared != null && declared > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
  const rawType = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const type = guessType(name, MIME.test(rawType) ? rawType : null);
  try {
    const folderId = await assistantFolder("Adjuntos");
    const blob = await uploadStream(req.body ?? new ArrayBuffer(0), type, declared, { max: MAX_BYTES });
    const node = await createFile(folderId, await uniqueName(folderId, name), { ...blob, type });
    return NextResponse.json({ id: node.id, name: node.name, type: node.type, size: node.size });
  } catch (e) {
    if (e instanceof DriveError && (e.code === "too_large" || e.code === "truncated")) return NextResponse.json({ error: "too_large" }, { status: 413 });
    if (e instanceof DriveError && e.code === "unavailable") return NextResponse.json({ error: "unavailable" }, { status: 503 });
    console.error("[assistant] attach:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "failed" }, { status: 502 });
  }
}
