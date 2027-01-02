// Files of the Assistant in the user's Drive: what they attach (Asistente/Adjuntos) and what it
// creates with MiniMax (Asistente/Creado). Runs as the current session (browser cookie, or the
// agent's token session inside runWithSession). Server-only.
import { createFile, createFolder, getNode, listChildren, uniqueName, uploadStream, validName, type DriveNode } from "../drive";

const ROOT = "Asistente";
export type AssistantFolder = "Adjuntos" | "Creado";

async function childFolder(parentId: string | null, name: string): Promise<string> {
  const hit = (await listChildren(parentId)).find((n) => n.isFolder && n.name.toLowerCase() === name.toLowerCase());
  return hit ? hit.id : (await createFolder(parentId, name)).id;
}

/** The folder id, creating Asistente/<sub> on first use. */
export async function assistantFolder(sub: AssistantFolder): Promise<string> {
  return childFolder(await childFolder(null, ROOT), sub);
}

/** Saves bytes as a new file in Asistente/<sub> (a numbered name if taken). */
export async function saveAssistantFile(sub: AssistantFolder, name: string, body: ArrayBuffer, type: string): Promise<DriveNode> {
  const folderId = await assistantFolder(sub);
  const clean = validName(name) ?? "archivo";
  const blob = await uploadStream(body, type, null);
  return createFile(folderId, await uniqueName(folderId, clean), { ...blob, type });
}

/** A file of the user's Drive by id (null when missing or a folder). */
export async function driveFile(id: string): Promise<DriveNode | null> {
  const n = await getNode(id).catch(() => null);
  return n && !n.isFolder ? n : null;
}
