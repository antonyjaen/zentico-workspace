"use client";

// A design (.fig) in the OpenPencil editor, framed from its own origin (src/lib/design.ts). The page
// hands it the Drive file through @open-pencil/embed and keeps every save; when the file is
// rewritten elsewhere (the agent's design_* tools, someone else's editor) it reloads it, unless this
// editor has unsaved edits, which it then offers to replace.
import { connectOpenPencil, type OpenPencilEditor } from "@open-pencil/embed";
import { ArrowLeft, Check, CircleAlert, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

type Status = "loading" | "saved" | "edited" | "saving" | "error";

export function DesignEditor({
  file,
  editorOrigin,
  embedder,
  back,
  embedded = false,
}: {
  file: { id: string; name: string; accountId: string | null; canEdit: boolean };
  /** The OpenPencil editor's origin (https://design.example.com). */
  editorOrigin: string;
  /** This app's origin, named to the frame as its embedder. */
  embedder: string;
  back: { href: string; label: string };
  /** Only the editor (no top bar), e.g. on a meeting's stage. */
  embedded?: boolean;
}) {
  const t = useTranslations("docs");
  const frame = useRef<HTMLIFrameElement>(null);
  const editor = useRef<OpenPencilEditor | null>(null);
  const edited = useRef(false);
  const ownSaveUntil = useRef(0);
  const [status, setStatus] = useState<Status>("loading");
  const [stale, setStale] = useState(false);
  const [agentAt, setAgentAt] = useState(0);
  const query = file.accountId ? `?account=${encodeURIComponent(file.accountId)}` : "";

  const load = useCallback(async () => {
    const ed = editor.current;
    if (!ed) return;
    const res = await fetch(`/api/design/${encodeURIComponent(file.id)}${query}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`load ${res.status}`);
    const bytes = await res.arrayBuffer();
    await ed.open(new File([bytes], file.name, { type: "application/x-figma" }), { save: file.canEdit });
    edited.current = false;
    setStale(false);
    setStatus("saved");
  }, [file.id, file.name, file.canEdit, query]);

  useEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    const abort = new AbortController();
    let off: (() => void) | undefined;
    void (async () => {
      try {
        const ed = await connectOpenPencil(iframe, {
          signal: abort.signal,
          save: async ({ file: saved }) => {
            if (!file.canEdit) throw new Error("This design is read-only for you");
            setStatus("saving");
            ownSaveUntil.current = Date.now() + 5000;
            const res = await fetch(`/api/design/${encodeURIComponent(file.id)}${query}`, {
              method: "PUT",
              headers: { "Content-Type": "application/x-figma" },
              body: saved,
            });
            if (!res.ok) {
              setStatus("error");
              throw new Error(`The design was not stored (${res.status})`);
            }
            edited.current = false;
            setStatus("saved");
            return {};
          },
        });
        editor.current = ed;
        off = ed.on("edited", ({ edited: e }: { edited: boolean }) => {
          edited.current = e;
          setStatus((s) => (s === "saving" ? s : e ? "edited" : "saved"));
        }) as unknown as () => void;
        await load();
      } catch (e) {
        if (!abort.signal.aborted) {
          console.error("[design] editor:", e);
          setStatus("error");
        }
      }
    })();
    return () => {
      abort.abort();
      if (typeof off === "function") off();
      editor.current?.close();
      editor.current = null;
    };
  }, [file.id, file.canEdit, query, load]);

  // Rewritten elsewhere: reload, or offer to when this editor has unsaved edits.
  useEffect(() => {
    const source = new EventSource(`/api/design/live?${new URLSearchParams({ file: file.id, ...(file.accountId ? { account: file.accountId } : {}) })}`);
    source.addEventListener("changed", (e) => {
      let c: { by?: string } = {};
      try {
        c = JSON.parse((e as MessageEvent<string>).data);
      } catch {
        return;
      }
      if (c.by !== "agent" && Date.now() < ownSaveUntil.current) return;
      if (c.by === "agent") setAgentAt(Date.now());
      if (edited.current) setStale(true);
      else void load().catch(() => setStatus("error"));
    });
    return () => source.close();
  }, [file.id, file.accountId, load]);

  useEffect(() => {
    if (!agentAt) return;
    const id = setTimeout(() => setAgentAt(0), 5000);
    return () => clearTimeout(id);
  }, [agentAt]);

  const src = `${editorOrigin}/?embedder=${encodeURIComponent(embedder)}`;

  return (
    <main className="sheet relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {!embedded && (
        <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-2">
          <Link
            href={back.href}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13.5px] text-ink-soft transition-colors hover:bg-hover hover:text-ink"
          >
            <ArrowLeft size={16} aria-hidden />
            <span className="hidden sm:inline">{back.label}</span>
          </Link>
          <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />
          <h1 className="min-w-0 truncate px-1.5 text-[14px] font-medium text-ink" title={file.name}>
            {file.name}
          </h1>
          <span role="status" aria-live="polite" className="ml-1 hidden shrink-0 items-center gap-1.5 text-[12.5px] text-ink-mute sm:inline-flex">
            {status === "loading" || status === "saving" ? (
              <Loader2 size={14} className="animate-spin" aria-hidden />
            ) : status === "error" ? (
              <CircleAlert size={14} className="text-danger" aria-hidden />
            ) : status === "saved" ? (
              <Check size={14} aria-hidden />
            ) : null}
            {t(`designStatus.${status}`)}
          </span>
        </div>
      )}
      {agentAt > 0 && (
        <span role="status" className="absolute top-14 right-3 z-20 inline-flex items-center gap-1.5 rounded-full bg-primary px-2.5 py-1 text-[12px] text-primary-ink shadow">
          <Sparkles size={13} aria-hidden />
          {t("designAgentChanged")}
        </span>
      )}
      {stale && (
        <div className="absolute inset-x-0 top-12 z-20 mx-auto flex w-fit items-center gap-2 rounded-md border border-line bg-sheet px-3 py-2 text-[13px] text-ink shadow">
          {t("designChangedElsewhere")}
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium hover:bg-hover">
            <RefreshCw size={13} aria-hidden />
            {t("designReload")}
          </button>
        </div>
      )}
      <iframe
        ref={frame}
        src={src}
        title={file.name}
        allow="clipboard-read; clipboard-write; fullscreen"
        className="min-h-0 w-full flex-1 border-0 bg-sheet-muted"
      />
    </main>
  );
}
