// OpenPencil design engine: runs OpenPencil's editor tools (the ones its MCP server exposes) on a
// design file, headless, for the workspace's agent tools (src/lib/mcp/design-tools.ts). Internal
// only: no port is published; the workspace container reaches it on the compose network.
//
//   GET  /tools                          → the tool list (name, effect: read|write, description)
//   GET  /tools/<name>                   → one tool with its input schema
//   POST /call?tool=<name>&write=1       body: the .fig file (may be empty for a new document),
//        header x-tool-args: <JSON args> → { result, file?: base64 of the changed .fig }
//
// Each call runs `openpencil tool call` in a fresh temp dir; nothing is kept between calls.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = ["bun", "/src/packages/cli/src/index.ts"];
const MAX_FILE = 50 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
const TOKEN = process.env.ENGINE_TOKEN ?? "";

async function run(args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn([...CLI, ...args], { stdin: stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", cwd: "/src" });
  if (stdin !== undefined && proc.stdin) {
    proc.stdin.write(stdin);
    proc.stdin.end();
  }
  const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out, err };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const parse = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return text.trim();
  }
};

let toolsCache: unknown = null;
const describeCache = new Map<string, unknown>();

/** A new, empty document (one page, no layers): the CLI's headless mode needs a file to start from. */
let blank: Uint8Array | null = null;
async function blankDocument(): Promise<Uint8Array> {
  if (blank) return blank;
  const dir = await mkdtemp(join(tmpdir(), "op-blank-"));
  try {
    await writeFile(join(dir, "blank.html"), "<!doctype html><html><body></body></html>");
    const r = await run(["import", join(dir, "blank.html"), "-o", join(dir, "blank.fig"), "--page-name", "Page 1"]);
    if (r.code !== 0) throw new Error(r.err.slice(-1000) || "could not create a blank document");
    blank = new Uint8Array(await readFile(join(dir, "blank.fig")));
    return blank;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

Bun.serve({
  port: Number(process.env.PORT ?? 8090),
  hostname: "0.0.0.0",
  async fetch(req) {
    const url = new URL(req.url);
    if (TOKEN && req.headers.get("authorization") !== `Bearer ${TOKEN}`) return json({ error: "unauthorized" }, 401);
    if (req.method === "GET" && url.pathname === "/health") return json({ ok: true });
    if (req.method === "GET" && url.pathname === "/tools") {
      if (!toolsCache) {
        const r = await run(["tool", "list", "--json"]);
        if (r.code !== 0) return json({ error: r.err.slice(-2000) || "tool list failed" }, 500);
        toolsCache = parse(r.out);
      }
      return json(toolsCache);
    }
    const one = /^\/tools\/([a-z][a-z0-9_]{0,63})$/.exec(url.pathname);
    if (req.method === "GET" && one) {
      if (!describeCache.has(one[1])) {
        const r = await run(["tool", "describe", one[1], "--json"]);
        if (r.code !== 0) return json({ error: r.err.slice(-1000) || "unknown tool" }, 404);
        describeCache.set(one[1], parse(r.out));
      }
      return json(describeCache.get(one[1]));
    }
    if (req.method === "POST" && url.pathname === "/call") {
      const tool = url.searchParams.get("tool") ?? "";
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(tool)) return json({ error: "bad tool name" }, 400);
      const write = url.searchParams.get("write") === "1";
      const argsText = req.headers.get("x-tool-args") ?? "{}";
      try {
        JSON.parse(argsText);
      } catch {
        return json({ error: "x-tool-args is not JSON" }, 400);
      }
      let body = new Uint8Array(await req.arrayBuffer());
      if (body.byteLength > MAX_FILE) return json({ error: "file too large" }, 413);
      // No file: start from a new, empty document.
      if (!body.byteLength) body = await blankDocument();
      const dir = await mkdtemp(join(tmpdir(), "op-"));
      try {
        const file = join(dir, "design.fig");
        const out = join(dir, "out.fig");
        const args = ["tool", "call", tool];
        await writeFile(file, body);
        args.push(file);
        args.push("--args-file", "-", "--json");
        if (write) args.push("-o", out);
        const r = await run(args, argsText);
        if (r.code !== 0) return json({ error: (r.err || r.out).slice(-4000) || `exit ${r.code}` }, 422);
        const result = parse(r.out);
        if (!write) return json({ result });
        const changed = await readFile(out).catch(() => null);
        return json({ result, file: changed ? Buffer.from(changed).toString("base64") : undefined });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    return json({ error: "not found" }, 404);
  },
});
console.log("openpencil engine listening");
