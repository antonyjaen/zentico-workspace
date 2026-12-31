// Drive and Docs tools: browse, read, write and edit files, manage folders, sharing and trash,
// create Docs documents and work with Excalidraw whiteboards. Every call runs with the user's
// own JMAP rights; accountId selects a shared space (omit for My Drive).
import { toDocs } from "@/app/(apps)/docs/list";
import { NATIVE, nativeKind, openHref } from "@/app/(apps)/docs/shared";
import { requireSession } from "../auth";
import {
  createFile,
  createFolder,
  destroyNodes,
  DriveError,
  fetchBlob,
  getAllNodes,
  getDriveAccounts,
  getDriveSession,
  getNode,
  getPath,
  getPrincipals as getPrincipalsById,
  getRootId,
  getSharing,
  getTrashId,
  descendantsOf,
  listChildren,
  listPrincipals,
  MAX_UPLOAD_BYTES,
  moveNodes,
  replaceContent,
  resolveAccount,
  RIGHT_KEYS,
  ROLE_RIGHTS,
  roleOf,
  searchNodes,
  setShare,
  updateNode,
  uploadStream,
  validName,
  type DriveNode,
  type PrincipalEntry,
  type ShareRole,
} from "../drive";
import { convertWithCollabora, docKind, MAX_CONVERT_BYTES, NEW_DOC } from "../wopi";
import { bool, id, idList, int, oneOf, str, strList, ToolError, type Args } from "./args";
import { extOf, extractText, isTextLike, readCapped, toArrayBuffer } from "./convert";
import { A, appUrl, B, fold, I, page, personName, S, type JsonSchema, type Tool } from "./kit";
import { markdownToHtml } from "./text";
import { editorFor, openDocuments, sendToEditor } from "../docs/live";
import { compileEdits, LiveEditError } from "../docs/live-ops";
import { buildElements, bump, num, patchElement, SKELETON_SCHEMA, summarizeElements, type WbElement } from "../whiteboard/elements";
import { publish as publishDashboard } from "../dashboard/store";

/* ------------------------------------------------------------------ helpers */

const WRITE_TYPES: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  json: "application/json",
};
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_EDIT_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_TOOL_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  ics: "text/calendar",
  vcf: "text/vcard",
  excalidraw: NATIVE.whiteboard.mediaType,
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  zip: "application/zip",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  rtf: "application/rtf",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
};
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
const mimeFor = (name: string) => MIME_BY_EXT[extOf(name)] ?? "application/octet-stream";

/** Link that opens a node for the user: Docs editors for their own documents, else Drive. */
function fileUrl(n: DriveNode, primary = true): string {
  const acct = primary ? "" : `account=${encodeURIComponent(n.accountId)}`;
  if (n.isFolder) return `${appUrl()}/drive?${acct ? `${acct}&` : ""}folder=${encodeURIComponent(n.id)}`;
  if (primary && (nativeKind(n.name) || docKind(n.name) || extOf(n.name) === "fig")) return `${appUrl()}${openHref(n.id, n.name)}`;
  return `${appUrl()}/api/drive/file/${encodeURIComponent(n.id)}${acct ? `?${acct}` : ""}`;
}

const compactNode = (n: DriveNode, primary = true) => ({
  id: n.id,
  name: n.name,
  folder: n.isFolder || undefined,
  type: n.isFolder ? undefined : n.type || undefined,
  size: n.isFolder ? undefined : n.size,
  modified: n.modified ?? undefined,
  parentId: n.parentId ?? undefined,
  accountId: primary ? undefined : n.accountId,
  readOnly: n.rights.mayModifyContent ? undefined : true,
  // Where the file opens, so agents link to it instead of guessing a path.
  url: fileUrl(n, primary),
});

/** The node or a ToolError; `kind` restricts it to a file or a folder. */
async function nodeArg(args: Args, key: string, accountId: string | undefined, kind?: "file" | "folder"): Promise<DriveNode> {
  const node = await getNode(id(args, key, { required: true }), accountId);
  if (!node) throw new ToolError(`${kind === "folder" ? "Folder" : "File"} not found`);
  if (kind === "file" && node.isFolder) throw new ToolError(`"${node.name}" is a folder`);
  if (kind === "folder" && !node.isFolder) throw new ToolError(`"${node.name}" is not a folder`);
  return node;
}

/** Validated account (null/undefined = My Drive), as its id plus whether it is the primary. */
async function accountArg(args: Args, key = "accountId"): Promise<{ accountId: string | undefined; primary: boolean }> {
  const v = id(args, key);
  if (!v) return { accountId: undefined, primary: true };
  const acc = await resolveAccount(v);
  return { accountId: acc.id, primary: acc.isPrimary };
}

/** Parent folder id from an argument (omitted, "", "root" = the root), checked to be a folder. */
async function folderArg(args: Args, key: string, accountId: string | undefined): Promise<string | null> {
  const v = id(args, key);
  if (!v || v === "root") return null;
  const folder = await getNode(v, accountId);
  if (!folder?.isFolder) throw new ToolError("Folder not found");
  if (!folder.rights.mayAddChildren) throw new ToolError(`You can't add files to "${folder.name}"`);
  return folder.id;
}

async function readNodeBytes(node: DriveNode, maxBytes: number) {
  const res = await fetchBlob(node);
  if (!res.ok) throw new ToolError(`Could not read the file (HTTP ${res.status})`);
  return readCapped(res, maxBytes);
}

const encode = (text: string) => toArrayBuffer(new TextEncoder().encode(text));

function encodeText(content: string, ext: string, max = MAX_TEXT_BYTES): ArrayBuffer {
  if (ext === "json" || ext === "excalidraw") {
    try {
      JSON.parse(content);
    } catch {
      throw new ToolError("Content is not valid JSON");
    }
  }
  const bytes = encode(content);
  if (bytes.byteLength > max) throw new ToolError(`Content is larger than ${Math.round(max / 1024 / 1024)} MB`);
  return bytes;
}

async function writeText(opts: {
  fileId?: string;
  name?: string;
  folderId?: string | null;
  content: string;
  overwrite: boolean;
  accountId?: string;
}): Promise<{ node: DriveNode; created: boolean }> {
  if (opts.fileId) {
    const node = await getNode(opts.fileId, opts.accountId);
    if (!node || node.isFolder) throw new ToolError("File not found");
    const ext = extOf(node.name);
    if (!WRITE_TYPES[ext]) throw new ToolError("Only .md, .txt and .json files can be written (use drive_upload for other files)");
    const next = await replaceContent(node.id, encodeText(opts.content, ext), WRITE_TYPES[ext], opts.accountId);
    return { node: next, created: false };
  }
  const name = validName(opts.name);
  if (!name) throw new ToolError('Provide "fileId" to overwrite, or a valid "name" to create a file');
  const ext = extOf(name);
  if (!WRITE_TYPES[ext]) throw new ToolError("The file name must end in .md, .txt or .json (use drive_upload for other files)");
  const body = encodeText(opts.content, ext);
  return storeFile({ name, folderId: opts.folderId ?? null, body, type: WRITE_TYPES[ext], overwrite: opts.overwrite, accountId: opts.accountId });
}

/** Creates a file (unique name in the folder), or replaces a same-named file when `overwrite`. */
export async function storeFile(opts: {
  name: string;
  folderId: string | null;
  body: ArrayBuffer;
  type: string;
  overwrite: boolean;
  accountId?: string;
}): Promise<{ node: DriveNode; created: boolean }> {
  if (opts.folderId) {
    const folder = await getNode(opts.folderId, opts.accountId);
    if (!folder?.isFolder) throw new ToolError("Folder not found");
  }
  if (opts.overwrite) {
    const existing = (await listChildren(opts.folderId, opts.accountId)).find(
      (n) => !n.isFolder && n.name.toLowerCase() === opts.name.toLowerCase(),
    );
    if (existing) return { node: await replaceContent(existing.id, opts.body, opts.type, opts.accountId), created: false };
  }
  const blob = await uploadStream(opts.body, opts.type, null, { accountId: opts.accountId });
  const node = await createFile(opts.folderId, opts.name, { ...blob, type: opts.type }, opts.accountId);
  return { node, created: true };
}

/** Throws when the file changed since the caller read it (optimistic concurrency). */
function checkVersion(node: DriveNode, args: Args) {
  const modified = str(args, "expectedModified", { max: 64 });
  const blobId = str(args, "expectedBlobId", { max: 512 });
  if ((modified && node.modified !== modified) || (blobId && node.blobId !== blobId)) {
    throw new ToolError(
      `The file changed since you read it (now modified ${node.modified ?? "?"}, blobId ${node.blobId ?? "?"}). Read it again and redo the edit.`,
    );
  }
}

const VERSION_PROPS: Record<string, JsonSchema> = {
  expectedModified: S('Only write if the file\'s "modified" still equals this (from drive_read_text / drive_get_info).'),
  expectedBlobId: S('Only write if the file\'s "blobId" still equals this (from drive_read_text / drive_get_info).'),
};

function cleanTitle(v: string): string {
  const t = v.replace(/[\u0000-\u001f\u007f/\\]/g, " ").trim();
  if (!t || t === "." || t === "..") throw new ToolError('"title" is required');
  return t.slice(0, 200);
}

/* ------------------------------------------------------------------ sharing */

const ROLES = ["viewer", "editor", "manager"] as const;

/** Resolves "ana@x.com", "ana", "Ana García", a group name or a principal id to one principal. */
function findPrincipal(who: string, principals: PrincipalEntry[], myDomain: string): PrincipalEntry {
  const w = who.trim();
  const lw = w.toLowerCase();
  const byId = principals.find((p) => p.id === w);
  if (byId) return byId;
  const byEmail = principals.filter((p) => p.email?.toLowerCase() === lw);
  if (byEmail.length) return byEmail[0];
  const local = lw.includes("@") ? lw.slice(0, lw.indexOf("@")) : lw;
  const byLocal = principals.filter((p) => p.email && p.email.toLowerCase().slice(0, p.email.indexOf("@")) === local);
  const pick = (list: PrincipalEntry[]) =>
    list.length === 1 ? list[0] : (list.find((p) => p.email?.toLowerCase().endsWith(`@${myDomain}`)) ?? null);
  const local1 = byLocal.length ? pick(byLocal) : null;
  if (local1) return local1;
  const fw = fold(w);
  const byName = principals.filter((p) => fold(p.name) === fw || (p.email && fold(personName(p.name, p.email)) === fw));
  const name1 = byName.length ? pick(byName) : null;
  if (name1) return name1;
  if (byLocal.length + byName.length > 1) throw new ToolError(`"${who}" matches several people or groups; use their full email`);
  throw new ToolError(`No person or group "${who}" in the directory`);
}

async function grantsOf(node: DriveNode, accountId: string | undefined) {
  const sharing = await getSharing(node.id, accountId);
  if (!sharing.supported) return null;
  const principals = (await listPrincipals()) ?? [];
  const known = new Map(principals.map((p) => [p.id, p]));
  const missing = Object.keys(sharing.shareWith).filter((pid) => !known.has(pid));
  for (const p of await getPrincipalsById(missing)) known.set(p.id, p);
  return Object.entries(sharing.shareWith)
    .map(([pid, rights]) => {
      const role = roleOf(rights);
      const p = known.get(pid);
      if (!role) return null;
      return {
        principalId: pid,
        name: p ? (p.email ? personName(p.name, p.email) : p.name) : pid,
        email: p?.email ?? undefined,
        group: p?.type === "group" || undefined,
        role,
      };
    })
    .filter((g): g is NonNullable<typeof g> => !!g);
}

/* --------------------------------------------------------------------- edits */

export type Edit =
  | { op: "replace"; find: string; replace: string; all: boolean; occurrence: number | null }
  | { op: "append"; text: string }
  | { op: "prepend"; text: string }
  | { op: "replace_lines"; startLine: number; endLine: number; text: string };

export function parseEdits(v: unknown): Edit[] {
  if (!Array.isArray(v) || !v.length || v.length > 50) throw new ToolError('"edits" must be a list of 1–50 edits');
  return v.map((raw, i) => {
    const e = (raw && typeof raw === "object" ? raw : {}) as Args;
    const where = `edits[${i}]`;
    const text = (key: string, required = true) => {
      const t = e[key];
      if (t == null && !required) return "";
      if (typeof t !== "string") throw new ToolError(`${where}.${key} must be a string`);
      if (t.length > MAX_EDIT_BYTES) throw new ToolError(`${where}.${key} is too long`);
      return t;
    };
    const op = String(e.op ?? "").replace("-", "_");
    if (op === "replace") {
      const find = text("find");
      if (!find) throw new ToolError(`${where}.find is empty`);
      const occurrence = e.occurrence == null ? null : Number(e.occurrence);
      if (occurrence !== null && (!Number.isInteger(occurrence) || occurrence < 1)) throw new ToolError(`${where}.occurrence must be a positive integer`);
      return { op, find, replace: text("replace", false), all: e.all === true, occurrence };
    }
    if (op === "append" || op === "prepend") return { op, text: text("text") };
    if (op === "replace_lines" || op === "replace_range") {
      const startLine = Number(e.startLine);
      const endLine = e.endLine == null ? startLine : Number(e.endLine);
      if (!Number.isInteger(startLine) || startLine < 1 || !Number.isInteger(endLine) || endLine < startLine - 1) {
        throw new ToolError(`${where}: startLine must be ≥ 1 and endLine ≥ startLine - 1 (endLine = startLine - 1 inserts before startLine)`);
      }
      return { op: "replace_lines", startLine, endLine, text: text("text", false) };
    }
    throw new ToolError(`${where}.op must be replace, append, prepend or replace_lines`);
  });
}

export function applyEdits(content: string, edits: Edit[]): { content: string; changes: string[] } {
  let out = content;
  const changes: string[] = [];
  edits.forEach((e, i) => {
    if (e.op === "append") {
      out = out && !out.endsWith("\n") && !e.text.startsWith("\n") ? `${out}\n${e.text}` : out + e.text;
      changes.push(`#${i + 1} appended ${e.text.length} chars`);
    } else if (e.op === "prepend") {
      out = e.text + (e.text.endsWith("\n") || !out ? "" : "\n") + out;
      changes.push(`#${i + 1} prepended ${e.text.length} chars`);
    } else if (e.op === "replace") {
      const positions: number[] = [];
      for (let at = out.indexOf(e.find); at !== -1; at = out.indexOf(e.find, at + e.find.length)) positions.push(at);
      if (!positions.length) throw new ToolError(`Edit #${i + 1}: the text to find was not found (it must match exactly, including whitespace)`);
      if (e.all) {
        out = out.split(e.find).join(e.replace);
        changes.push(`#${i + 1} replaced ${positions.length} occurrence(s)`);
        return;
      }
      if (positions.length > 1 && e.occurrence === null) {
        throw new ToolError(`Edit #${i + 1}: the text appears ${positions.length} times; pass all=true, an occurrence number, or more context`);
      }
      const at = positions[(e.occurrence ?? 1) - 1];
      if (at === undefined) throw new ToolError(`Edit #${i + 1}: there are only ${positions.length} occurrence(s)`);
      out = out.slice(0, at) + e.replace + out.slice(at + e.find.length);
      changes.push(`#${i + 1} replaced 1 occurrence`);
    } else {
      const lines = out.split("\n");
      if (e.startLine > lines.length + 1) throw new ToolError(`Edit #${i + 1}: the file has only ${lines.length} lines`);
      const replacement = e.text === "" ? [] : e.text.replace(/\n$/, "").split("\n");
      const removed = Math.max(0, Math.min(e.endLine, lines.length) - e.startLine + 1);
      lines.splice(e.startLine - 1, removed, ...replacement);
      out = lines.join("\n");
      changes.push(`#${i + 1} replaced lines ${e.startLine}–${e.endLine} (${removed} removed, ${replacement.length} inserted)`);
    }
  });
  return { content: out, changes };
}

/* --------------------------------------------------------------- whiteboards */

type Scene = { type?: string; elements: WbElement[]; [k: string]: unknown };

const MAX_WB_BYTES = 10 * 1024 * 1024;

async function loadWhiteboard(args: Args) {
  const { accountId, primary } = await accountArg(args);
  const node = await nodeArg(args, "fileId", accountId, "file");
  if (nativeKind(node.name) !== "whiteboard") throw new ToolError(`"${node.name}" is not a whiteboard (.excalidraw)`);
  const { bytes, truncated } = node.blobId ? await readNodeBytes(node, MAX_WB_BYTES) : { bytes: new Uint8Array(), truncated: false };
  if (truncated) throw new ToolError("The whiteboard is too large");
  const text = new TextDecoder().decode(bytes).trim();
  let scene: Scene;
  try {
    scene = text ? (JSON.parse(text) as Scene) : (JSON.parse(NATIVE.whiteboard.blank) as Scene);
  } catch {
    throw new ToolError("The whiteboard file is not valid Excalidraw JSON");
  }
  if (!scene || typeof scene !== "object" || (scene.elements != null && !Array.isArray(scene.elements))) throw new ToolError("Unexpected whiteboard format");
  scene.elements ??= [];
  return { node, scene, accountId, primary };
}

/**
 * Writes a whiteboard back (refusing if it changed since it was read) and tells the user's open
 * Dashboards, whose whiteboard components then show the change live.
 */
async function saveWhiteboard(node: DriveNode, scene: Scene, accountId: string | undefined, email: string) {
  const body = encodeText(JSON.stringify(scene), "excalidraw", MAX_WB_BYTES);
  const latest = await getNode(node.id, accountId);
  if (latest && (latest.blobId !== node.blobId || latest.modified !== node.modified)) {
    throw new ToolError("The whiteboard changed while editing. Try again.");
  }
  const next = await replaceContent(node.id, body, NATIVE.whiteboard.mediaType, accountId);
  publishDashboard(email, { type: "file", fileId: node.id });
  return next;
}

/** Creates an empty whiteboard in My Drive's root (dashboard_add_widget type=whiteboard without a file). */
export async function createWhiteboard(title: string): Promise<{ id: string; name: string; url: string }> {
  const { node } = await storeFile({
    name: `${cleanTitle(title).replace(/\.excalidraw$/i, "")}.${NATIVE.whiteboard.ext}`,
    folderId: null,
    body: encode(NATIVE.whiteboard.blank),
    type: NATIVE.whiteboard.mediaType,
    overwrite: false,
  });
  return { id: node.id, name: node.name, url: `${appUrl()}${openHref(node.id, node.name)}` };
}

/** Shape/label/arrow changes for whiteboard_update_elements (same shape as meeting_whiteboard_update). */
const WB_CHANGE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    text: { type: "string", description: "New text (a shape's label, or a text element)." },
    x: { type: "number" },
    y: { type: "number" },
    w: { type: "number" },
    h: { type: "number" },
    stroke: { type: "string", description: "Stroke color, #rrggbb." },
    fill: { type: "string", description: "Fill color, #rrggbb." },
  },
  required: ["id"],
};

/* -------------------------------------------------------------------- tools */

const ACCOUNT_PROP = S("Shared space / account id (omit for My Drive).");
const DOC_KINDS = ["document", "spreadsheet", "presentation", "markdown", "whiteboard"] as const;
type ToolDocKind = (typeof DOC_KINDS)[number];
const kindName = (k: string): ToolDocKind => (k === "text" ? "document" : (k as ToolDocKind));

export const DRIVE_TOOLS: Tool[] = [
  {
    name: "drive_list",
    description: "Lists a Drive folder (default: My Drive root). Folders first, then files by name.",
    inputSchema: {
      type: "object",
      properties: {
        folderId: S("Folder id (omit for the root)."),
        accountId: ACCOUNT_PROP,
        limit: I("Max entries.", 1, 500, 100),
        position: I("Offset for pagination.", 0, 100_000, 0),
      },
    },
    async run(args) {
      const folderId = id(args, "folderId") ?? null;
      const { accountId, primary } = await accountArg(args);
      const limit = int(args, "limit", { min: 1, max: 500, def: 100 });
      const position = int(args, "position", { min: 0, max: 100_000, def: 0 });
      if (folderId) {
        const folder = await getNode(folderId, accountId);
        if (!folder?.isFolder) throw new ToolError("Folder not found");
      }
      const all = (await listChildren(folderId, accountId))
        .filter((n) => n.role !== "trash")
        .sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name));
      const { total, nextPosition, items } = page(all, position, limit);
      return { folderId, total, nextPosition, entries: items.map((n) => compactNode(n, primary)) };
    },
  },
  {
    name: "drive_search",
    description: "Finds Drive files and folders whose name contains the text (case- and accent-insensitive).",
    inputSchema: {
      type: "object",
      properties: {
        query: S("Text contained in the name."),
        accountId: ACCOUNT_PROP,
        limit: I("Max results.", 1, 200, 50),
      },
      required: ["query"],
    },
    async run(args) {
      const q = str(args, "query", { required: true, max: 200 }).trim();
      if (!q) throw new ToolError('"query" is required');
      const limit = int(args, "limit", { min: 1, max: 200, def: 50 });
      const { accountId, primary } = await accountArg(args);
      const found = await searchNodes(q, accountId);
      found.sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""));
      return { total: found.length, results: found.slice(0, limit).map((n) => compactNode(n, primary)) };
    },
  },
  {
    name: "drive_get_info",
    description:
      "Details of a Drive file or folder: path, size, type, dates, your rights, who it is shared with (and their role), and its link. Returns modified/blobId for safe edits.",
    inputSchema: { type: "object", properties: { fileId: S("File or folder id."), accountId: ACCOUNT_PROP }, required: ["fileId"] },
    async run(args) {
      const { accountId, primary } = await accountArg(args);
      const node = await nodeArg(args, "fileId", accountId);
      const [path, shares] = await Promise.all([getPath(node.id, accountId).catch(() => [] as DriveNode[]), grantsOf(node, accountId).catch(() => null)]);
      const rights = RIGHT_KEYS.filter((k) => node.rights[k]).map((k) => k.replace(/^may/, "").replace(/^./, (c) => c.toLowerCase()));
      return {
        id: node.id,
        name: node.name,
        folder: node.isFolder || undefined,
        type: node.isFolder ? undefined : node.type,
        size: node.isFolder ? undefined : node.size,
        created: node.created ?? undefined,
        modified: node.modified ?? undefined,
        blobId: node.blobId ?? undefined,
        path: `/${path.slice(0, -1).map((p) => p.name).join("/")}`,
        parentId: node.parentId ?? undefined,
        accountId: primary ? undefined : node.accountId,
        docKind: node.isFolder ? undefined : (nativeKind(node.name) ?? (docKind(node.name) ? kindName(docKind(node.name)!) : undefined)),
        yourRights: rights,
        sharedWith: shares ?? undefined,
        sharingSupported: shares ? undefined : false,
        url: fileUrl(node, primary),
      };
    },
  },
  {
    name: "drive_read_text",
    description:
      "Reads a Drive file as text: Markdown, plain text, CSV, JSON, HTML (as text), Excalidraw JSON, transcripts…; office documents (docx, xlsx, pptx, odt…) are converted to text via Collabora when available. Other files return binary=true. Also returns modified/blobId for drive_edit_text.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("File id (from drive_list / drive_search)."),
        accountId: ACCOUNT_PROP,
        maxBytes: I("Read at most this many bytes of a text file.", 1, MAX_EDIT_BYTES, MAX_TEXT_BYTES),
        rawHtml: B("Return HTML files as HTML source instead of text."),
      },
      required: ["fileId"],
    },
    async run(args) {
      const { accountId } = await accountArg(args);
      const node = await nodeArg(args, "fileId", accountId, "file");
      const maxBytes = int(args, "maxBytes", { min: 1, max: MAX_EDIT_BYTES, def: MAX_TEXT_BYTES });
      const meta = { id: node.id, name: node.name, type: node.type, size: node.size, modified: node.modified ?? undefined, blobId: node.blobId ?? undefined };
      const textual = isTextLike(node.name, node.type);
      if (!textual && node.size > MAX_CONVERT_BYTES) return { ...meta, binary: true, reason: "file too large to convert to text" };
      const { bytes, truncated } = !node.blobId ? { bytes: new Uint8Array(), truncated: false } : await readNodeBytes(node, textual ? maxBytes : MAX_CONVERT_BYTES);
      const out = await extractText(bytes, node.name, node.type, { maxChars: Number.MAX_SAFE_INTEGER, partial: truncated, rawHtml: bool(args, "rawHtml") });
      if (!out.ok) return { ...meta, binary: true, reason: out.reason };
      return {
        ...meta,
        truncated: out.truncated || undefined,
        format: out.via === "html" ? "text (from HTML)" : out.via === "collabora" ? "text (converted with Collabora)" : out.via === "pdf" ? "text (from PDF)" : undefined,
        content: out.text,
      };
    },
  },
  {
    name: "drive_write_text",
    description:
      "Creates or overwrites a .md, .txt or .json file in Drive (max 1 MB). Pass fileId to overwrite, or name (+ folderId) to create. Prefer drive_edit_text for changes to an existing file.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Existing file to overwrite."),
        name: S('New file name ending in .md, .txt or .json, e.g. "notes.md".'),
        folderId: S("Folder for a new file (omit for the root)."),
        overwrite: B("When creating by name and a file with that name exists in the folder, overwrite it (default: create a numbered copy)."),
        content: S("Full file content."),
        accountId: ACCOUNT_PROP,
        ...VERSION_PROPS,
      },
      required: ["content"],
    },
    write: true,
    destructive: true,
    async run(args) {
      const content = str(args, "content", { max: MAX_TEXT_BYTES }) ?? "";
      const { accountId, primary } = await accountArg(args);
      const fileId = id(args, "fileId");
      if (fileId) {
        const current = await getNode(fileId, accountId);
        if (current) checkVersion(current, args);
      }
      const { node, created } = await writeText({
        fileId,
        name: str(args, "name", { max: 255 }),
        folderId: await folderArg(args, "folderId", accountId),
        overwrite: bool(args, "overwrite"),
        content,
        accountId,
      });
      return { created, id: node.id, name: node.name, size: node.size, modified: node.modified ?? undefined, url: fileUrl(node, primary) };
    },
  },
  {
    name: "drive_edit_text",
    description:
      'Edits a text file in place (Markdown, txt, CSV, JSON, HTML…) without resending it whole. Edits run in order: {op:"replace", find, replace, all?, occurrence?} (exact text), {op:"append", text}, {op:"prepend", text}, {op:"replace_lines", startLine, endLine, text} (1-based, inclusive; endLine = startLine-1 inserts). Pass expectedModified/expectedBlobId from drive_read_text so concurrent changes are not overwritten.',
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("File id."),
        accountId: ACCOUNT_PROP,
        edits: {
          type: "array",
          description: "Edits applied in order.",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["replace", "append", "prepend", "replace_lines"] },
              find: { type: "string" },
              replace: { type: "string" },
              all: { type: "boolean" },
              occurrence: { type: "integer", minimum: 1 },
              text: { type: "string" },
              startLine: { type: "integer", minimum: 1 },
              endLine: { type: "integer", minimum: 0 },
            },
            required: ["op"],
          },
        },
        dryRun: B("Return the result without saving."),
        ...VERSION_PROPS,
      },
      required: ["fileId", "edits"],
    },
    write: true,
    destructive: true,
    async run(args, ctx) {
      const { accountId, primary } = await accountArg(args);
      const node = await nodeArg(args, "fileId", accountId, "file");
      if (!isTextLike(node.name, node.type)) throw new ToolError(`"${node.name}" is not a text file`);
      if (!node.rights.mayModifyContent) throw new ToolError(`You can't edit "${node.name}"`);
      checkVersion(node, args);
      const edits = parseEdits(args.edits);
      const { bytes, truncated } = !node.blobId ? { bytes: new Uint8Array(), truncated: false } : await readNodeBytes(node, MAX_EDIT_BYTES);
      if (truncated) throw new ToolError("The file is larger than 5 MB and can't be edited here");
      const before = new TextDecoder().decode(bytes);
      const { content, changes } = applyEdits(before, edits);
      if (bool(args, "dryRun")) return { dryRun: true, changes, content };
      if (content === before) return { changed: false, changes };
      const body = encodeText(content, extOf(node.name), MAX_EDIT_BYTES);
      // Last check right before writing: someone may have saved while we edited.
      const latest = await getNode(node.id, accountId);
      if (latest && (latest.blobId !== node.blobId || latest.modified !== node.modified)) {
        throw new ToolError("The file changed while editing. Read it again and redo the edit.");
      }
      const type = MIME.test(node.type) && node.type !== "application/octet-stream" ? node.type : mimeFor(node.name);
      const next = await replaceContent(node.id, body, type, accountId);
      if (nativeKind(node.name) === "whiteboard") publishDashboard(ctx.session.email, { type: "file", fileId: node.id });
      return { changed: true, changes, id: next.id, name: next.name, size: next.size, modified: next.modified ?? undefined, blobId: next.blobId ?? undefined, url: fileUrl(next, primary) };
    },
  },
  {
    name: "drive_upload",
    description:
      "Uploads a file to Drive from text (`text`) or base64 bytes (`contentBase64`), up to 10 MB. The media type is taken from the name's extension unless given.",
    inputSchema: {
      type: "object",
      properties: {
        name: S('File name with extension, e.g. "report.pdf".'),
        folderId: S("Folder id (omit for the root)."),
        accountId: ACCOUNT_PROP,
        text: S("File content as text (UTF-8)."),
        contentBase64: S("File content as base64."),
        mediaType: S('Media type, e.g. "application/pdf" (default: from the extension).'),
        overwrite: B("Replace a file with the same name in the folder (default: create a numbered copy)."),
      },
      required: ["name"],
    },
    write: true,
    async run(args) {
      const name = validName(str(args, "name", { required: true, max: 255 }));
      if (!name) throw new ToolError('"name" is not a valid file name');
      const { accountId, primary } = await accountArg(args);
      const text = str(args, "text", { max: MAX_UPLOAD_TOOL_BYTES });
      const b64 = str(args, "contentBase64", { max: Math.ceil((MAX_UPLOAD_TOOL_BYTES * 4) / 3) + 1024 });
      if ((text == null) === (b64 == null)) throw new ToolError('Pass exactly one of "text" or "contentBase64"');
      let body: ArrayBuffer;
      if (b64 != null) {
        const clean = b64.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) throw new ToolError('"contentBase64" is not valid base64');
        body = toArrayBuffer(Buffer.from(clean, "base64"));
      } else body = encode(text ?? "");
      if (body.byteLength > MAX_UPLOAD_TOOL_BYTES || body.byteLength > MAX_UPLOAD_BYTES) throw new ToolError("The file is larger than 10 MB");
      const typeArg = str(args, "mediaType", { max: 255 });
      if (typeArg && !MIME.test(typeArg)) throw new ToolError('"mediaType" is not a valid media type');
      const type = typeArg ?? (text != null && mimeFor(name) === "application/octet-stream" ? "text/plain" : mimeFor(name));
      const { node, created } = await storeFile({
        name,
        folderId: await folderArg(args, "folderId", accountId),
        body,
        type,
        overwrite: bool(args, "overwrite"),
        accountId,
      });
      return { created, ...compactNode(node, primary), url: fileUrl(node, primary) };
    },
  },
  {
    name: "drive_create_folder",
    description: "Creates a folder in Drive (a numbered name is used if one with that name exists).",
    inputSchema: {
      type: "object",
      properties: { name: S("Folder name."), parentId: S("Parent folder id (omit for the root)."), accountId: ACCOUNT_PROP },
      required: ["name"],
    },
    write: true,
    async run(args) {
      const name = validName(str(args, "name", { required: true, max: 255 }));
      if (!name) throw new ToolError('"name" is not a valid folder name');
      const { accountId, primary } = await accountArg(args);
      const node = await createFolder(await folderArg(args, "parentId", accountId), name, accountId);
      return { id: node.id, name: node.name, url: fileUrl(node, primary) };
    },
  },
  {
    name: "drive_rename",
    description: "Renames a file or folder. A file keeps its extension when the new name has none (so it still opens in the same editor).",
    inputSchema: {
      type: "object",
      properties: { fileId: S("File or folder id."), name: S("New name."), accountId: ACCOUNT_PROP },
      required: ["fileId", "name"],
    },
    write: true,
    async run(args) {
      const { accountId } = await accountArg(args);
      const node = await nodeArg(args, "fileId", accountId);
      if (!node.rights.mayRename) throw new ToolError(`You can't rename "${node.name}"`);
      let name = validName(str(args, "name", { required: true, max: 255 }));
      if (!name) throw new ToolError('"name" is not a valid name');
      const oldExt = extOf(node.name);
      if (!node.isFolder && oldExt && !extOf(name)) name = validName(`${name}.${oldExt}`);
      if (!name) throw new ToolError('"name" is not a valid name');
      if (name === node.name) return { id: node.id, name, unchanged: true };
      const siblings = await listChildren(node.parentId, accountId).catch(() => [] as DriveNode[]);
      if (siblings.some((s) => s.id !== node.id && s.name.toLowerCase() === name!.toLowerCase())) {
        throw new ToolError(`"${name}" already exists in that folder`);
      }
      await updateNode(node.id, { name }, accountId);
      return { id: node.id, oldName: node.name, name };
    },
  },
  {
    name: "drive_move",
    description: "Moves files or folders into another folder of the same Drive/space (targetFolderId omitted or \"root\" = the root).",
    inputSchema: {
      type: "object",
      properties: {
        fileIds: A("File or folder ids to move."),
        targetFolderId: S('Destination folder id ("root" or omit for the root).'),
        accountId: ACCOUNT_PROP,
      },
      required: ["fileIds"],
    },
    write: true,
    async run(args) {
      const { accountId } = await accountArg(args);
      const ids = [...new Set(idList(args, "fileIds", 200))];
      if (!ids.length) throw new ToolError('"fileIds" is required');
      const target = await folderArg(args, "targetFolderId", accountId);
      try {
        await moveNodes(ids, target, accountId);
      } catch (e) {
        if (e instanceof DriveError && e.code === "cycle") throw new ToolError("A folder can't be moved into itself or one of its subfolders");
        throw e;
      }
      return { moved: ids.length, targetFolderId: target ?? "root" };
    },
  },
  {
    name: "drive_copy",
    description:
      "Copies a file (not folders) into a folder, possibly in another space, without re-uploading when it stays in the same Drive. The copy gets a numbered name if the name is taken.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("File id to copy."),
        accountId: ACCOUNT_PROP,
        targetFolderId: S("Destination folder (default: the same folder)."),
        targetAccountId: S("Destination space / account (default: the same as the source)."),
        name: S("Name of the copy (default: the original name)."),
      },
      required: ["fileId"],
    },
    write: true,
    async run(args) {
      const { accountId } = await accountArg(args);
      const node = await nodeArg(args, "fileId", accountId, "file");
      if (!node.blobId) throw new ToolError("This file has no content to copy");
      const dest = args.targetAccountId != null ? await accountArg(args, "targetAccountId") : { accountId, primary: !accountId };
      const sameAccount = (dest.accountId ?? null) === (accountId ?? null);
      const target = args.targetFolderId != null ? await folderArg(args, "targetFolderId", dest.accountId) : sameAccount ? node.parentId : null;
      const name = validName(str(args, "name", { max: 255 }) ?? node.name);
      if (!name) throw new ToolError('"name" is not a valid file name');
      let blob: { blobId: string; type: string; size: number };
      if (sameAccount) blob = { blobId: node.blobId, type: node.type, size: node.size };
      else {
        // Blob ids belong to one account: stream the bytes over to the destination.
        const res = await fetchBlob(node);
        if (!res.ok || !res.body) throw new ToolError(`Could not read the file (HTTP ${res.status})`);
        blob = await uploadStream(res.body, node.type, node.size || null, { accountId: dest.accountId });
      }
      const rootId = await getRootId(dest.accountId).catch(() => null);
      const copy = await createFile(target === rootId ? null : target, name, { ...blob, type: node.type }, dest.accountId);
      return { copied: true, ...compactNode(copy, dest.primary), url: fileUrl(copy, dest.primary) };
    },
  },
  {
    name: "drive_delete",
    description:
      "Moves files or folders to the Drive trash (or deletes them permanently when there is no trash, or with permanent=true). Requires confirm=true: ask the user first.",
    inputSchema: {
      type: "object",
      properties: {
        fileIds: A("File or folder ids."),
        accountId: ACCOUNT_PROP,
        permanent: B("Delete permanently instead of moving to the trash."),
        confirm: B("Must be true: the user confirmed the deletion."),
      },
      required: ["fileIds", "confirm"],
    },
    write: true,
    destructive: true,
    async run(args) {
      if (args.confirm !== true) throw new ToolError("Deleting needs confirm=true. Ask the user to confirm first.");
      const { accountId } = await accountArg(args);
      const ids = [...new Set(idList(args, "fileIds", 200))];
      if (!ids.length) throw new ToolError('"fileIds" is required');
      const nodes = await Promise.all(ids.map((i) => getNode(i, accountId)));
      const missing = ids.filter((_, i) => !nodes[i]);
      if (missing.length) throw new ToolError(`Not found: ${missing.join(", ")}`);
      const denied = nodes.filter((n) => n && !n.rights.mayDelete).map((n) => n!.name);
      if (denied.length) throw new ToolError(`You can't delete: ${denied.join(", ")}`);
      if (nodes.some((n) => n!.role != null)) throw new ToolError("System folders can't be deleted");
      const trashId = await getTrashId(accountId);
      const inTrash = trashId ? descendantsOf(await getAllNodes(accountId), trashId) : new Set<string>();
      const names = nodes.map((n) => n!.name);
      if (trashId && !bool(args, "permanent") && !ids.some((i) => inTrash.has(i))) {
        await moveNodes(ids, trashId, accountId);
        return { trashed: names };
      }
      await destroyNodes(ids, accountId);
      return { deletedPermanently: names };
    },
  },
  {
    name: "drive_share",
    description:
      'Shares a file or folder with people or groups of the organization (by email, name or group name) as viewer, editor or manager, or removes their access. Returns who has access afterwards.',
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("File or folder id."),
        accountId: ACCOUNT_PROP,
        add: A("People or groups to grant access to (emails, names or group names)."),
        role: S('Role for "add": "viewer" (default), "editor" or "manager".', { enum: [...ROLES] }),
        remove: A("People or groups whose access is removed."),
      },
      required: ["fileId"],
    },
    write: true,
    async run(args) {
      const { accountId } = await accountArg(args);
      const node = await nodeArg(args, "fileId", accountId);
      if (!node.rights.mayShare) throw new ToolError(`You can't change who has access to "${node.name}"`);
      const add = strList(args, "add", { max: 50 });
      const remove = strList(args, "remove", { max: 50 });
      if (!add.length && !remove.length) throw new ToolError('Pass "add" and/or "remove"');
      const role = oneOf(args, "role", ROLES, "viewer") as ShareRole;
      const principals = await listPrincipals();
      if (!principals) throw new ToolError("Sharing with people isn't available on this server");
      const [{ email }, session] = await Promise.all([requireSession(), getDriveSession()]);
      const myDomain = email.slice(email.indexOf("@") + 1).toLowerCase();
      const done: string[] = [];
      for (const [list, rights] of [
        [add, ROLE_RIGHTS[role]],
        [remove, null],
      ] as const) {
        for (const who of list) {
          const p = findPrincipal(who, principals, myDomain);
          if (session?.selfPrincipalId && p.id === session.selfPrincipalId) throw new ToolError("You can't change your own access");
          await setShare(node.id, p.id, rights, accountId);
          done.push(`${rights ? `${role}:` : "removed:"} ${p.email ? personName(p.name, p.email) : p.name}`);
        }
      }
      return { name: node.name, changes: done, sharedWith: (await grantsOf(node, accountId).catch(() => null)) ?? undefined };
    },
  },
  {
    name: "drive_list_shared_with_me",
    description:
      "Lists what others share with you: shared spaces (team drives) and people's shared folders/files. Pass accountId (and folderId) to browse inside one.",
    inputSchema: {
      type: "object",
      properties: {
        accountId: S("Browse this shared space / account (from a previous call)."),
        folderId: S("Folder inside that account."),
        limit: I("Max entries.", 1, 500, 100),
        position: I("Offset for pagination.", 0, 100_000, 0),
      },
    },
    async run(args) {
      const limit = int(args, "limit", { min: 1, max: 500, def: 100 });
      const position = int(args, "position", { min: 0, max: 100_000, def: 0 });
      const accounts = (await getDriveAccounts()).filter((a) => a.kind !== "personal");
      const wanted = id(args, "accountId");
      const folderId = id(args, "folderId") ?? null;
      if (wanted && !accounts.some((a) => a.id === wanted)) throw new ToolError("Unknown shared account");
      const list = wanted ? accounts.filter((a) => a.id === wanted) : accounts;
      const entries = (
        await Promise.all(
          list.map(async (a) =>
            (await listChildren(wanted ? folderId : null, a.id).catch(() => [] as DriveNode[]))
              .filter((n) => n.role == null)
              .map((n) => ({ ...compactNode(n, false), owner: a.name, space: a.kind === "space" || undefined })),
          ),
        )
      )
        .flat()
        .sort((x, y) => Number(!!y.folder) - Number(!!x.folder) || x.name.localeCompare(y.name));
      const { total, nextPosition, items } = page(entries, position, limit);
      return {
        accounts: wanted ? undefined : accounts.map((a) => ({ accountId: a.id, name: a.name, kind: a.kind, readOnly: a.isReadOnly || undefined })),
        total,
        nextPosition,
        entries: items,
      };
    },
  },
  {
    name: "docs_list",
    description: "Lists Docs documents (office documents, spreadsheets, presentations, Markdown docs and whiteboards), newest first, optionally by kind or name.",
    inputSchema: {
      type: "object",
      properties: {
        kind: S("Only this kind.", { enum: [...DOC_KINDS] }),
        query: S("Name contains (case- and accent-insensitive)."),
        limit: I("Max results.", 1, 200, 50),
        position: I("Offset for pagination.", 0, 100_000, 0),
      },
    },
    async run(args) {
      const kind = args.kind == null ? null : oneOf(args, "kind", DOC_KINDS, "document");
      const q = fold(str(args, "query", { max: 200 })?.trim() ?? "");
      const limit = int(args, "limit", { min: 1, max: 200, def: 50 });
      const position = int(args, "position", { min: 0, max: 100_000, def: 0 });
      const [all, rootId, trashId] = await Promise.all([getAllNodes(), getRootId(), getTrashId()]);
      const docs = toDocs(all, rootId, trashId, null)
        .filter((d) => (!kind || kindName(d.kind) === kind) && (!q || fold(d.name).includes(q)))
        .sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""));
      const { total, nextPosition, items } = page(docs, position, limit);
      return {
        total,
        nextPosition,
        docs: items.map((d) => ({
          id: d.id,
          name: d.name,
          kind: kindName(d.kind),
          folder: d.location ?? undefined,
          modified: d.modified ?? undefined,
          size: d.size,
          url: `${appUrl()}${openHref(d.id, d.kind)}`,
        })),
      };
    },
  },
  {
    name: "docs_create",
    description:
      "Creates a Docs document and returns its link: document, spreadsheet, presentation (office files edited in Collabora), markdown or whiteboard. Optional initial content: Markdown for document/markdown, CSV for spreadsheet.",
    inputSchema: {
      type: "object",
      properties: {
        kind: S("Kind of document.", { enum: [...DOC_KINDS] }),
        title: S("Title (becomes the file name)."),
        content: S("Initial content: Markdown (document, markdown) or CSV (spreadsheet)."),
        folderId: S("Drive folder id (omit for the root)."),
      },
      required: ["kind", "title"],
    },
    write: true,
    async run(args) {
      const kind = oneOf(args, "kind", DOC_KINDS, "document");
      if (args.kind == null) throw new ToolError('"kind" is required');
      const title = cleanTitle(str(args, "title", { required: true, max: 200 }));
      const content = str(args, "content", { max: MAX_TEXT_BYTES });
      const folderId = await folderArg(args, "folderId", undefined);
      let name: string;
      let type: string;
      let body: ArrayBuffer;
      if (kind === "markdown" || kind === "whiteboard") {
        const spec = NATIVE[kind];
        if (kind === "whiteboard" && content) throw new ToolError("Whiteboards start empty; add shapes with whiteboard_add_elements");
        name = `${title.replace(new RegExp(`\\.(${spec.exts.join("|")})$`, "i"), "")}.${spec.ext}`;
        type = spec.mediaType;
        body = encode(kind === "markdown" ? (content ?? "") : spec.blank);
      } else {
        const spec = NEW_DOC[kind === "document" ? "text" : kind];
        name = `${title}.${spec.ext}`;
        type = spec.type;
        body = new ArrayBuffer(0);
        if (content) {
          if (kind === "presentation") throw new ToolError("Presentations can't start with content; create it empty");
          // Collabora turns HTML (from the Markdown) into a Writer file and CSV into a Calc file.
          const source = kind === "document"
            ? `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title.replace(/[<&]/g, "")}</title></head><body>${markdownToHtml(content)}</body></html>`
            : content;
          let converted: ArrayBuffer | null;
          try {
            converted = await convertWithCollabora(new TextEncoder().encode(source), kind === "document" ? "content.html" : "content.csv", spec.ext);
          } catch (e) {
            console.error("[mcp] docs_create convert:", e instanceof Error ? e.message : e);
            throw new ToolError("Could not convert the content into an office document; create it empty or as a markdown doc");
          }
          if (!converted) throw new ToolError("Initial content for office documents needs Collabora (COLLABORA_URL is not set)");
          body = converted;
        }
      }
      const { node } = await storeFile({ name, folderId, body, type, overwrite: false });
      return { id: node.id, name: node.name, kind, url: `${appUrl()}${openHref(node.id, node.name)}` };
    },
  },
  {
    name: "docs_create_markdown",
    description: "Creates a Markdown document (opens in the Docs Markdown editor) and returns its link. Good for meeting notes, summaries and plans.",
    inputSchema: {
      type: "object",
      properties: {
        title: S('Document title (becomes "<title>.md").'),
        content: S("Markdown content."),
        folderId: S("Drive folder id (omit for the root)."),
      },
      required: ["title", "content"],
    },
    write: true,
    async run(args) {
      const title = cleanTitle(str(args, "title", { required: true, max: 200 }).replace(/\.(md|markdown)$/i, ""));
      const { node } = await writeText({
        name: `${title}.md`,
        folderId: await folderArg(args, "folderId", undefined),
        overwrite: false,
        content: str(args, "content", { max: MAX_TEXT_BYTES }) ?? "",
      });
      return { id: node.id, name: node.name, url: fileUrl(node) };
    },
  },
  {
    name: "docs_live_list",
    description:
      "Lists the office documents (Writer, Calc, Impress) you have open in Docs right now. docs_live_edit changes those live, in front of everyone editing them. editorLanguage is the editor's UI language: Calc formulas must use it (e.g. =SUMA(B2:B3) for es).",
    inputSchema: { type: "object", properties: {} },
    async run(_args, ctx) {
      const documents = openDocuments(ctx.session.email).map((d) => ({
        ...d,
        kind: kindName(d.kind),
        url: `${appUrl()}/docs/edit/${encodeURIComponent(d.fileId)}${d.accountId ? `?account=${encodeURIComponent(d.accountId)}` : ""}`,
      }));
      return documents.length
        ? { documents }
        : { documents, hint: "No office document is open. Ask the user to open it in Docs (docs_list / docs_create give its link)." };
    },
  },
  {
    name: "docs_live_read",
    description:
      "Reads an office document as text, including unsaved changes when it is open in Docs (it asks the open editor to save first). Documents and presentations come back as text, spreadsheets as CSV (first sheet).",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Document id (from docs_live_list, docs_list or drive_search)."),
        accountId: S("Account of a document shared with you (as given by docs_live_list / drive_list_shared_with_me); omit for your own."),
        maxChars: I("Return at most this many characters.", 100, 1_000_000, 100_000),
      },
      required: ["fileId"],
    },
    async run(args, ctx) {
      const { accountId, primary } = await accountArg(args);
      const liveAccount = primary ? null : (accountId ?? null);
      const node = await nodeArg(args, "fileId", accountId, "file");
      const maxChars = int(args, "maxChars", { min: 100, max: 1_000_000, def: 100_000 });
      const open = editorFor(ctx.session.email, node.id, liveAccount);
      let saved: boolean | undefined;
      if (open) {
        const r = await sendToEditor(ctx.session.email, node.id, { type: "save" }, liveAccount);
        saved = r.ok;
      }
      const fresh = (await getNode(node.id, accountId)) ?? node;
      if (fresh.size > MAX_CONVERT_BYTES) throw new ToolError("This document is too large to read as text");
      const { bytes, truncated } = await readNodeBytes(fresh, MAX_CONVERT_BYTES);
      const out = await extractText(bytes, fresh.name, fresh.type, { maxChars, partial: truncated });
      if (!out.ok) throw new ToolError(`Could not read it as text: ${out.reason}`);
      return {
        id: fresh.id,
        name: fresh.name,
        open: !!open,
        savedBeforeReading: saved,
        editorLanguage: open?.lang,
        truncated: out.truncated || undefined,
        content: out.text,
      };
    },
  },
  {
    name: "docs_live_edit",
    description:
      "Edits an office document that is open in Docs, live: everyone in it sees the changes appear as if typed, and Ctrl+Z (or op undo) reverts them. The edits run in order in the user's own editor view (inserting at the cursor uses their cursor). " +
      'Ops: {op:"insert", text, at?: "end"|"start"|"cursor" (default end), style?: "title"|"heading1"|"heading2"|"heading3"|"body"|"bullet"|"numbered"} (documents; each line of text becomes a paragraph, a bullet/numbered block is one list); ' +
      '{op:"replace_all", find, replace} (documents, spreadsheets, presentations); {op:"format", find, bold?, italic?, style?} (documents; applies to every match); ' +
      '{op:"set_cells", start?: "A1", rows?: [[...], ...], cells?: {"B2": 5}} (spreadsheets; values starting with = are formulas in the editor language, see docs_live_list); {op:"undo", times?}. ' +
      "The document must be open in Docs by this user; read it first with docs_live_read.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Document id (from docs_live_list)."),
        accountId: S("Account of a document shared with you (from docs_live_list); omit for your own."),
        edits: { type: "array", description: "Edits to apply, in order (see the tool description).", items: { type: "object" } },
      },
      required: ["fileId", "edits"],
    },
    write: true,
    // Changes only a document the user has open in front of them, visibly and undoably (like typing),
    // so meeting / dashboard commands don't stop for a confirmation on every edit.
    selfService: true,
    async run(args, ctx) {
      const { accountId, primary } = await accountArg(args);
      const liveAccount = primary ? null : (accountId ?? null);
      const node = await nodeArg(args, "fileId", accountId, "file");
      const open = editorFor(ctx.session.email, node.id, liveAccount);
      if (!open) {
        const href = `${appUrl()}/docs/edit/${encodeURIComponent(node.id)}${liveAccount ? `?account=${encodeURIComponent(liveAccount)}` : ""}`;
        throw new ToolError(`"${node.name}" is not open in Docs (or on the meeting stage). Ask the user to open ${href} and try again.`);
      }
      let steps;
      try {
        steps = compileEdits(open.kind, args.edits);
      } catch (e) {
        if (e instanceof LiveEditError) throw new ToolError(e.message);
        throw e;
      }
      const r = await sendToEditor(ctx.session.email, node.id, { type: "uno", steps }, liveAccount);
      if (!r.ok) throw new ToolError(r.error === "not_open" ? `"${node.name}" was closed in Docs` : r.error);
      return { id: node.id, name: node.name, applied: (args.edits as unknown[]).length, commands: steps.length, editorLanguage: open.lang };
    },
  },
  {
    name: "whiteboard_read",
    description:
      "Summarizes an Excalidraw whiteboard: element counts, the drawing's bounds and each element (id, type, position, size, text or label, arrow endpoints). Returns modified for whiteboard_add_elements. To draw in front of the user, show the board on their Dashboard (dashboard_add_widget type=whiteboard): changes made with the whiteboard_* tools appear there live.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Whiteboard (.excalidraw) file id."),
        accountId: ACCOUNT_PROP,
        limit: I("Max elements listed.", 1, 1000, 200),
        position: I("Offset for pagination.", 0, 100_000, 0),
      },
      required: ["fileId"],
    },
    async run(args) {
      const { node, scene } = await loadWhiteboard(args);
      const live = scene.elements.filter((e) => e && !e.isDeleted);
      const counts: Record<string, number> = {};
      for (const e of live) counts[e.type] = (counts[e.type] ?? 0) + 1;
      // Labels inside shapes are listed with their shape, not separately.
      const listed = summarizeElements(scene.elements);
      const xs = live.flatMap((e) => [num(e.x, 0), num(e.x, 0) + num(e.width, 0)]);
      const ys = live.flatMap((e) => [num(e.y, 0), num(e.y, 0) + num(e.height, 0)]);
      const limit = int(args, "limit", { min: 1, max: 1000, def: 200 });
      const position = int(args, "position", { min: 0, max: 100_000, def: 0 });
      const { total, nextPosition, items } = page(listed, position, limit);
      const r = Math.round;
      return {
        id: node.id,
        name: node.name,
        modified: node.modified ?? undefined,
        counts,
        bounds: live.length ? { x: r(Math.min(...xs)), y: r(Math.min(...ys)), width: r(Math.max(...xs) - Math.min(...xs)), height: r(Math.max(...ys) - Math.min(...ys)) } : null,
        total,
        nextPosition,
        elements: items,
      };
    },
  },
  {
    name: "whiteboard_add_elements",
    description:
      'Adds simple elements to an Excalidraw whiteboard: rectangles/ellipses/diamonds (optional `label` text inside), free text, and arrows/lines. Arrows connect elements with from/to (an existing element id, or the `ref` of an element added in the same call), or use x,y + endX,endY. Elements without x/y are laid out in a row below the drawing. A board shown on the user\'s Dashboard (whiteboard component) updates live; several small calls draw step by step.',
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Whiteboard (.excalidraw) file id."),
        accountId: ACCOUNT_PROP,
        elements: { type: "array", description: "Elements to add (max 200).", items: SKELETON_SCHEMA },
        ...VERSION_PROPS,
      },
      required: ["fileId", "elements"],
    },
    write: true,
    // Drawing is visible as it happens (live on the Dashboard) and undoable, like the meeting stage.
    selfService: true,
    async run(args, ctx) {
      const { node, scene, accountId, primary } = await loadWhiteboard(args);
      if (!node.rights.mayModifyContent) throw new ToolError(`You can't edit "${node.name}"`);
      checkVersion(node, args);
      if (!Array.isArray(args.elements) || !args.elements.length || args.elements.length > 200) throw new ToolError('"elements" must be a list of 1–200 elements');
      const { added, refs } = buildElements(args.elements as unknown[], scene.elements);

      scene.elements = [...scene.elements, ...added];
      const next = await saveWhiteboard(node, scene, accountId, ctx.session.email);
      return {
        added: added.filter((e) => !(e.type === "text" && e.containerId)).length,
        ids: Object.fromEntries([...refs].map(([ref, e]) => [ref, e.id])),
        modified: next.modified ?? undefined,
        url: fileUrl(next, primary),
      };
    },
  },
  {
    name: "whiteboard_update_elements",
    description:
      "Changes elements on an Excalidraw whiteboard: text (or a shape's label), position, size, colors. Ids come from whiteboard_read or whiteboard_add_elements. Updates live on the user's Dashboard when the board is shown there.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Whiteboard (.excalidraw) file id."),
        accountId: ACCOUNT_PROP,
        changes: { type: "array", description: "Max 50.", items: WB_CHANGE_SCHEMA },
        ...VERSION_PROPS,
      },
      required: ["fileId", "changes"],
    },
    write: true,
    // Drawing is visible as it happens (live on the Dashboard) and undoable, like the meeting stage.
    selfService: true,
    async run(args, ctx) {
      const { node, scene, accountId, primary } = await loadWhiteboard(args);
      if (!node.rights.mayModifyContent) throw new ToolError(`You can't edit "${node.name}"`);
      checkVersion(node, args);
      if (!Array.isArray(args.changes) || !args.changes.length || args.changes.length > 50) throw new ToolError('"changes" must be a list of 1–50 changes');
      const byId = new Map(scene.elements.filter((e) => e && !e.isDeleted).map((e) => [e.id, e]));
      let changed = 0;
      for (const raw of args.changes as Args[]) {
        const el = byId.get(String(raw?.id ?? ""));
        if (!el) throw new ToolError(`No element "${String(raw?.id ?? "")}" on that whiteboard`);
        // whiteboard_add_elements names these label / backgroundColor / strokeColor / width /
        // height: take those too, so an agent reusing them isn't silently ignored.
        const patch = {
          ...raw,
          text: raw.text ?? raw.label,
          fill: raw.fill ?? raw.backgroundColor,
          stroke: raw.stroke ?? raw.strokeColor,
          w: raw.w ?? raw.width,
          h: raw.h ?? raw.height,
        };
        // patchElement edits in place; a label it creates for an unlabelled shape is new.
        for (const c of patchElement(el, patch as Parameters<typeof patchElement>[1], byId)) {
          if (!scene.elements.includes(c)) {
            scene.elements.push(c);
            byId.set(c.id, c);
          }
          changed++;
        }
      }
      const next = await saveWhiteboard(node, scene, accountId, ctx.session.email);
      return { changed, modified: next.modified ?? undefined, url: fileUrl(next, primary) };
    },
  },
  {
    name: "whiteboard_remove_elements",
    description:
      "Removes elements from an Excalidraw whiteboard (with their labels and the arrows bound to them), or everything with all=true. Updates live on the user's Dashboard when the board is shown there.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Whiteboard (.excalidraw) file id."),
        accountId: ACCOUNT_PROP,
        ids: { type: "array", items: { type: "string" }, description: "Element ids to remove." },
        all: B("Clear the whole whiteboard."),
        ...VERSION_PROPS,
      },
      required: ["fileId"],
    },
    write: true,
    destructive: true,
    async run(args, ctx) {
      const { node, scene, accountId, primary } = await loadWhiteboard(args);
      if (!node.rights.mayModifyContent) throw new ToolError(`You can't edit "${node.name}"`);
      checkVersion(node, args);
      const live = scene.elements.filter((e) => e && !e.isDeleted);
      let ids: Set<string>;
      if (bool(args, "all")) ids = new Set(live.map((e) => e.id));
      else {
        const asked = Array.isArray(args.ids) ? args.ids.filter((x): x is string => typeof x === "string") : [];
        if (!asked.length) throw new ToolError('Pass "ids" or all=true');
        const missing = asked.find((id) => !live.some((e) => e.id === id));
        if (missing) throw new ToolError(`No element "${missing}" on that whiteboard`);
        ids = new Set(asked);
        // Labels inside removed shapes and arrows bound to them go too.
        for (const e of live) {
          const sb = (e.startBinding as { elementId?: string } | null)?.elementId;
          const eb = (e.endBinding as { elementId?: string } | null)?.elementId;
          if ((e.containerId && ids.has(String(e.containerId))) || (sb && ids.has(sb)) || (eb && ids.has(eb))) ids.add(e.id);
        }
      }
      if (!ids.size) return { removed: 0 };
      // Marked deleted (with a new version) rather than dropped, the way Excalidraw itself deletes,
      // so open views and editors merge the removal instead of resurrecting the element.
      for (const e of live) if (ids.has(e.id)) bump(Object.assign(e, { isDeleted: true }));
      const next = await saveWhiteboard(node, scene, accountId, ctx.session.email);
      return { removed: ids.size, modified: next.modified ?? undefined, url: fileUrl(next, primary) };
    },
  },
];
