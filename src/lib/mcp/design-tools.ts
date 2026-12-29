// Design (.fig) tools: the agent runs OpenPencil's own editor tools (the 100+ its MCP server and
// built-in assistant use: JSX rendering, layers, auto layout, components, variables, export…) on a
// design in Drive, headless, through the internal engine (lib/design.ts). Each change is saved to
// the file and every open editor of it (Docs, the meeting stage) reloads, so people watch it build.
import { DESIGN_MEDIA_TYPE, designChanged, designKey, EngineError, engineTool, engineTools, isDesignName, MAX_DESIGN_BYTES, runEngineTool } from "../design";
import { fetchBlob, getNode, ID, replaceContent, resolveAccount, type DriveNode } from "../drive";
import { str, ToolError, type Args } from "./args";
import { storeFile } from "./drive-tools";
import { appUrl, S, type Tool } from "./kit";

const ACCOUNT = S("Account of a design shared with you; omit for your own Drive.");

async function designArg(args: Args): Promise<{ node: DriveNode; accountId: string; primary: boolean }> {
  const fileId = str(args, "fileId", { required: true, max: 255 });
  const accountParam = str(args, "accountId", { max: 255 });
  if (!ID.test(fileId) || (accountParam && !ID.test(accountParam))) throw new ToolError("Invalid id");
  const acc = await resolveAccount(accountParam ?? null).catch(() => null);
  if (!acc) throw new ToolError("Unknown account");
  const node = await getNode(fileId, acc.id);
  if (!node || node.isFolder) throw new ToolError("Design not found");
  if (!isDesignName(node.name)) throw new ToolError(`"${node.name}" is not a design (.fig)`);
  return { node, accountId: acc.id, primary: acc.isPrimary };
}

async function bytesOf(node: DriveNode): Promise<Uint8Array> {
  if (!node.blobId) return new Uint8Array(0);
  if (node.size > MAX_DESIGN_BYTES) throw new ToolError("This design is too large for the design tools");
  const res = await fetchBlob(node);
  if (!res.ok) throw new ToolError(`Could not read the design (HTTP ${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

const href = (node: DriveNode, primary: boolean) =>
  `${appUrl()}/docs/design/${encodeURIComponent(node.id)}${primary ? "" : `?account=${encodeURIComponent(node.accountId)}`}`;

/** The tool's arguments as given (an object), never trusted beyond being JSON. */
function toolArgs(args: Args): Record<string, unknown> {
  const a = args.args ?? {};
  if (typeof a !== "object" || Array.isArray(a)) throw new ToolError('"args" must be an object');
  if (JSON.stringify(a).length > 200_000) throw new ToolError('"args" is too large');
  return a as Record<string, unknown>;
}

const toolName = (args: Args) => {
  const t = str(args, "tool", { required: true, max: 64 });
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(t)) throw new ToolError(`"${t}" is not a tool name (see design_tools)`);
  return t;
};

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof EngineError) throw new ToolError(e.message);
    throw e;
  }
}

export const DESIGN_TOOLS: Tool[] = [
  {
    name: "design_tools",
    description:
      "Lists OpenPencil's design tools (the ones its editor and MCP server use: render JSX into frames, edit layers and auto layout, components, variables, export…) that design_call runs on a .fig design. Pass query to filter; read one tool's input schema with design_tool_schema.",
    inputSchema: { type: "object", properties: { query: S("Only tools whose name or description contains this.") } },
    async run(args) {
      const q = str(args, "query", { max: 80 })?.toLowerCase();
      const tools = await guard(engineTools);
      return {
        tools: tools
          .filter((t) => !q || `${t.name} ${t.description ?? ""}`.toLowerCase().includes(q))
          .map((t) => ({ name: t.name, changes: t.effect === "write", description: (t.description ?? "").split("\n")[0].slice(0, 200) })),
      };
    },
  },
  {
    name: "design_tool_schema",
    description: "Describes one OpenPencil design tool: what it does and its input schema (the `args` design_call takes for it).",
    inputSchema: { type: "object", properties: { tool: S("Tool name from design_tools.") }, required: ["tool"] },
    async run(args) {
      const name = toolName(args);
      if (!(await guard(engineTools)).some((t) => t.name === name)) throw new ToolError(`No design tool "${name}" (see design_tools)`);
      return guard(() => engineTool(name));
    },
  },
  {
    name: "design_call",
    description:
      "Runs one OpenPencil design tool on a .fig design in Drive and saves the result there. Everyone with the design open (Docs, the meeting stage) sees it reload with the change, so build a design step by step. args: the tool's input (design_tool_schema).",
    inputSchema: {
      type: "object",
      properties: {
        fileId: S("Design id (from design_create, drive_search or docs_list)."),
        accountId: ACCOUNT,
        tool: S("Tool name from design_tools."),
        args: { type: "object", description: "The tool's input (see design_tool_schema)." },
      },
      required: ["fileId", "tool"],
    },
    write: true,
    // Visible as it happens to everyone with the design open, like the stage and live document edits.
    selfService: true,
    async run(args) {
      const { node, accountId, primary } = await designArg(args);
      const tool = toolName(args);
      const input = toolArgs(args);
      const known = (await guard(engineTools)).find((t) => t.name === tool);
      if (!known) throw new ToolError(`No design tool "${tool}" (see design_tools)`);
      const before = await bytesOf(node);
      if (!before.byteLength) throw new ToolError("This design file is empty; recreate it with design_create");
      // Reading tools leave the file alone; only the changing ones write it back.
      const { result, file } = await guard(() => runEngineTool(tool, input, before, known.effect === "write"));
      let saved = false;
      if (file && file.byteLength && !Buffer.from(file).equals(Buffer.from(before))) {
        if (!node.rights.mayModifyContent) throw new ToolError(`You can't change "${node.name}"`);
        if (file.byteLength > MAX_DESIGN_BYTES) throw new ToolError("The changed design is too large to save");
        await replaceContent(node.id, file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, DESIGN_MEDIA_TYPE, accountId);
        designChanged(designKey(node.accountId, node.id), "agent");
        saved = true;
      }
      return { id: node.id, name: node.name, tool, saved, result, url: href(node, primary) };
    },
  },
  {
    name: "design_create",
    description:
      "Creates a new design (.fig) in Drive and returns its id and link (opens in OpenPencil in Docs). Optionally builds its first content with one design tool (tool + args, e.g. a JSX render); keep building with design_call. Put it in front of a call with meeting_stage_show_document.",
    inputSchema: {
      type: "object",
      properties: {
        title: S('Name (becomes "<title>.fig").'),
        folderId: S("Drive folder id (omit for the root)."),
        tool: S("Optional design tool to run first (see design_tools)."),
        args: { type: "object", description: "That tool's input." },
      },
      required: ["title"],
    },
    write: true,
    async run(args) {
      const title = str(args, "title", { required: true, max: 200 })
        .replace(/\.fig$/i, "")
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
        .trim();
      if (!title) throw new ToolError('"title" is empty');
      const folderId = str(args, "folderId", { max: 255 }) ?? null;
      if (folderId && !ID.test(folderId)) throw new ToolError("Invalid folder id");
      const tool = args.tool == null ? null : toolName(args);
      // The engine starts from a new, empty document (one page) when it gets no file.
      const { result, file } = await guard(() => runEngineTool(tool ?? "get_document_info", tool ? toolArgs(args) : {}, new Uint8Array(0), true));
      if (!file || !file.byteLength) throw new ToolError("The design engine returned no document");
      const { node } = await storeFile({
        name: `${title}.fig`,
        folderId,
        body: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer,
        type: DESIGN_MEDIA_TYPE,
        overwrite: false,
      });
      return { id: node.id, name: node.name, url: href(node, true), ...(tool ? { tool, result } : {}) };
    },
  },
];
