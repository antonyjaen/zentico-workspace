"use client";

// The Assistant: a full-page chat with the user's agent over the whole workspace, laid out like
// ChatGPT / Claude: conversations in a sidebar, one conversation in the middle. Messages go through
// the same queue as the Widgets chat (marked as from the Assistant, so the prompt asks for
// generative UI); a conversation's state arrives over the dashboard's SSE stream (?session=).
// Write actions wait for the user's Approve here.
import {
  ArrowUp,
  Check,
  Copy,
  Loader2,
  PanelLeft,
  Pencil,
  RotateCcw,
  Search,
  Bot,
  Square,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CHAT_TEXT_MAX, isFinalTurn, type ChatState, type TurnView } from "../widgets/model";
import { viewerTimeZone } from "../widgets/widgets";
import { AttachButton, MessageText, PendingAttachments, uploadAttachment, withAttachments, type Attachment } from "./Attachments";
import { Answer } from "./Zui";

export type SessionView = { id: string; title: string; createdAt: number; updatedAt: number };

const WHERE = { app: "assistant", path: "/assistant" };
const SIDEBAR_KEY = "zw.assistant.sidebar";
const post = (url: string, body: unknown, method = "POST") =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

const SUGGESTIONS = ["mail", "calendar", "tasks", "drive", "design", "whiteboard", "meetings", "contacts"] as const;

export function AssistantChat({
  initial,
  sessions: initialSessions,
  current,
  ready,
  agentName,
}: {
  initial: ChatState;
  sessions: SessionView[];
  current: string | null;
  ready: boolean;
  agentName: string;
}) {
  const t = useTranslations("assistant");
  const router = useRouter();
  const [sessions, setSessions] = useState(initialSessions);
  const [active, setActive] = useState(current);
  // Bumped by "New chat" so the conversation remounts even when the URL was already /assistant.
  const [nonce, setNonce] = useState(0);
  const [open, setOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => setSessions(initialSessions), [initialSessions]);
  useEffect(() => setActive(current), [current]);
  useEffect(() => {
    try {
      if (localStorage.getItem(SIDEBAR_KEY) === "closed") setOpen(false);
    } catch {
      // storage unavailable: keep it open
    }
  }, []);
  const toggle = () => {
    setOpen((v) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, v ? "closed" : "open");
      } catch {
        // ignore
      }
      return !v;
    });
  };

  const newChat = () => {
    setMobileOpen(false);
    setActive(null);
    setNonce((n) => n + 1);
    router.push("/assistant");
  };
  const openSession = (id: string) => {
    setMobileOpen(false);
    if (id === active) return;
    setActive(id);
    router.push(`/assistant?c=${encodeURIComponent(id)}`);
  };
  const created = (s: SessionView) => {
    setActive(s.id);
    setSessions((list) => [s, ...list.filter((x) => x.id !== s.id)]);
    // Shallow: the conversation stays mounted; the URL now points at it.
    window.history.replaceState(null, "", `/assistant?c=${encodeURIComponent(s.id)}`);
  };
  const touched = (id: string) =>
    setSessions((list) => {
      const s = list.find((x) => x.id === id);
      return s ? [{ ...s, updatedAt: Date.now() }, ...list.filter((x) => x.id !== id)] : list;
    });
  const renamed = (s: SessionView) => setSessions((list) => list.map((x) => (x.id === s.id ? s : x)));
  const removed = (id: string) => {
    setSessions((list) => list.filter((x) => x.id !== id));
    if (id === active) newChat();
  };

  const title = sessions.find((s) => s.id === active)?.title ?? t("newChat");
  const sidebar = (
    <Sidebar
      sessions={sessions}
      active={active}
      onNew={newChat}
      onOpen={openSession}
      onRenamed={renamed}
      onRemoved={removed}
      onClose={() => (mobileOpen ? setMobileOpen(false) : toggle())}
    />
  );

  return (
    <main className="sheet relative flex min-h-0 flex-1">
      {open && <aside className="hidden w-64 shrink-0 border-r border-line bg-sheet-muted md:flex md:flex-col">{sidebar}</aside>}
      {mobileOpen && (
        <div className="absolute inset-0 z-30 flex md:hidden">
          <aside className="flex w-72 max-w-[85%] flex-col border-r border-line bg-sheet-muted shadow-xl">{sidebar}</aside>
          <button type="button" className="flex-1 bg-black/30" aria-label={t("closeSidebar")} onClick={() => setMobileOpen(false)} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-1 px-2">
          <IconButton label={t("openSidebar")} onClick={() => setMobileOpen(true)} className="md:hidden">
            <PanelLeft size={17} aria-hidden />
          </IconButton>
          {!open && (
            <>
              <IconButton label={t("openSidebar")} onClick={toggle} className="hidden md:grid">
                <PanelLeft size={17} aria-hidden />
              </IconButton>
              <IconButton label={t("newChat")} onClick={newChat} className="hidden md:grid">
                <SquarePen size={16} aria-hidden />
              </IconButton>
            </>
          )}
          <h1 className="min-w-0 truncate px-2 text-[14px] font-medium text-ink">{title}</h1>
        </header>
        <Conversation
          key={`${current ?? "new"}-${nonce}`}
          initial={initial}
          sessionId={active}
          ready={ready}
          agentName={agentName}
          onCreated={created}
          onSent={touched}
        />
      </div>
    </main>
  );
}

function IconButton({ label, onClick, className = "", children }: { label: string; onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`grid h-8 w-8 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-hover hover:text-ink ${className}`}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ sidebar */

const DAY = 86_400_000;
type Group = "today" | "yesterday" | "week" | "month" | "older";

function groupOf(at: number, now: Date): Group {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (at >= start) return "today";
  if (at >= start - DAY) return "yesterday";
  if (at >= start - 7 * DAY) return "week";
  if (at >= start - 30 * DAY) return "month";
  return "older";
}

function Sidebar({
  sessions,
  active,
  onNew,
  onOpen,
  onRenamed,
  onRemoved,
  onClose,
}: {
  sessions: SessionView[];
  active: string | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRenamed: (s: SessionView) => void;
  onRemoved: (id: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("assistant");
  const [query, setQuery] = useState("");
  // Grouped by the viewer's own clock, after mount (the server's day may differ).
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => setNow(new Date()), [sessions]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? sessions.filter((s) => s.title.toLowerCase().includes(q)) : sessions;
    const out = new Map<Group | "all", SessionView[]>();
    for (const s of list) {
      const g = now ? groupOf(s.updatedAt, now) : "all";
      out.set(g, [...(out.get(g) ?? []), s]);
    }
    return [...out.entries()];
  }, [sessions, query, now]);

  return (
    <>
      <div className="flex items-center justify-between gap-1 px-2 pt-2">
        <IconButton label={t("closeSidebar")} onClick={onClose}>
          <PanelLeft size={17} aria-hidden />
        </IconButton>
        <IconButton label={t("newChat")} onClick={onNew}>
          <SquarePen size={16} aria-hidden />
        </IconButton>
      </div>
      <div className="px-2 pt-2">
        <button
          type="button"
          onClick={onNew}
          className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-[13.5px] font-medium text-ink hover:bg-hover"
        >
          <SquarePen size={15} aria-hidden />
          {t("newChat")}
        </button>
        <label className="mt-1 flex h-9 items-center gap-2 rounded-lg px-2.5 text-ink-mute focus-within:bg-sheet focus-within:ring-1 focus-within:ring-line-strong">
          <Search size={15} aria-hidden />
          <input
            id="assistant-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-mute"
          />
        </label>
      </div>
      <nav className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label={t("history")}>
        {sessions.length === 0 ? (
          <p className="px-2.5 py-2 text-[12.5px] text-ink-mute">{t("noChats")}</p>
        ) : groups.length === 0 ? (
          <p className="px-2.5 py-2 text-[12.5px] text-ink-mute">{t("noMatches")}</p>
        ) : (
          groups.map(([g, list]) => (
            <section key={g} className="mb-3">
              {g !== "all" && <h2 className="px-2.5 pt-2 pb-1 text-[11.5px] font-medium text-ink-mute">{t(`groups.${g}`)}</h2>}
              <ul className="flex flex-col">
                {list.map((s) => (
                  <SessionItem key={s.id} s={s} active={s.id === active} onOpen={onOpen} onRenamed={onRenamed} onRemoved={onRemoved} />
                ))}
              </ul>
            </section>
          ))
        )}
      </nav>
    </>
  );
}

function SessionItem({
  s,
  active,
  onOpen,
  onRenamed,
  onRemoved,
}: {
  s: SessionView;
  active: boolean;
  onOpen: (id: string) => void;
  onRenamed: (s: SessionView) => void;
  onRemoved: (id: string) => void;
}) {
  const t = useTranslations("assistant");
  const [mode, setMode] = useState<"view" | "rename" | "delete">("view");
  const [name, setName] = useState(s.title);
  const [busy, setBusy] = useState(false);

  const rename = async () => {
    const title = name.trim();
    if (!title || title === s.title) return setMode("view");
    setBusy(true);
    const res = await post(`/api/assistant/sessions/${s.id}`, { title }, "PATCH").catch(() => null);
    setBusy(false);
    if (res?.ok) onRenamed(((await res.json()) as { session: SessionView }).session);
    setMode("view");
  };
  const remove = async () => {
    setBusy(true);
    const res = await post(`/api/assistant/sessions/${s.id}`, undefined, "DELETE").catch(() => null);
    setBusy(false);
    if (res?.ok) onRemoved(s.id);
    else setMode("view");
  };

  if (mode === "rename")
    return (
      <li className="px-1 py-0.5">
        <input
          id={`rename-${s.id}`}
          autoFocus
          value={name}
          maxLength={80}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void rename()}
          onKeyDown={(e) => {
            if (e.key === "Enter") void rename();
            if (e.key === "Escape") {
              setName(s.title);
              setMode("view");
            }
          }}
          aria-label={t("rename")}
          className="h-8 w-full rounded-md border border-line-strong bg-sheet px-2 text-[13.5px] text-ink outline-none"
        />
      </li>
    );

  if (mode === "delete")
    return (
      <li className="flex items-center gap-1 rounded-lg bg-sheet px-2.5 py-1.5 text-[12.5px]">
        <span className="min-w-0 flex-1 truncate text-ink-soft">{t("deleteConfirm")}</span>
        <button type="button" disabled={busy} onClick={() => void remove()} className="font-medium text-danger hover:underline">
          {t("delete")}
        </button>
        <button type="button" onClick={() => setMode("view")} className="text-ink-soft hover:underline">
          {t("keep")}
        </button>
      </li>
    );

  return (
    <li className={`group flex items-center rounded-lg ${active ? "bg-hover" : "hover:bg-hover"}`}>
      <button
        type="button"
        onClick={() => onOpen(s.id)}
        aria-current={active ? "page" : undefined}
        title={s.title}
        className={`min-w-0 flex-1 truncate px-2.5 py-2 text-left text-[13.5px] ${active ? "font-medium text-ink" : "text-ink-soft"}`}
      >
        {s.title}
      </button>
      <span className={`flex shrink-0 items-center pr-1 ${active ? "flex" : "hidden group-focus-within:flex group-hover:flex"}`}>
        <button type="button" onClick={() => setMode("rename")} aria-label={t("rename")} title={t("rename")} className="grid h-7 w-7 place-items-center rounded text-ink-mute hover:text-ink">
          <Pencil size={13} aria-hidden />
        </button>
        <button type="button" onClick={() => setMode("delete")} aria-label={t("delete")} title={t("delete")} className="grid h-7 w-7 place-items-center rounded text-ink-mute hover:text-danger">
          <Trash2 size={13} aria-hidden />
        </button>
      </span>
    </li>
  );
}

/* ------------------------------------------------------------- conversation */

function Conversation({
  initial,
  sessionId,
  ready,
  agentName,
  onCreated,
  onSent,
}: {
  initial: ChatState;
  sessionId: string | null;
  ready: boolean;
  agentName: string;
  onCreated: (s: SessionView) => void;
  onSent: (id: string) => void;
}) {
  const t = useTranslations("assistant");
  const locale = useLocale();
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const [chat, setChat] = useState(initial);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [atts, setAtts] = useState<Attachment[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const last = chat.turns[chat.turns.length - 1];

  // Only a saved conversation has a stream; a new one starts with its first message.
  useEffect(() => {
    if (!sessionId) return;
    const es = new EventSource(`/api/dashboard/events?session=${encodeURIComponent(sessionId)}`);
    es.addEventListener("chat", (e) => {
      try {
        setChat(JSON.parse((e as MessageEvent<string>).data) as ChatState);
      } catch {
        // A malformed frame: the next one carries the full state again.
      }
    });
    return () => es.close();
  }, [sessionId]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.turns.length, last?.status, last?.steps.length, last?.result]);

  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(id);
  }, [flash]);

  /** Adds files to the message: each uploads to Drive right away and shows as a chip. */
  const addFiles = (files: File[]) => {
    for (const file of files.slice(0, 10)) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setAtts((a) => [...a, { key, name: file.name || "archivo", type: file.type, size: file.size }]);
      void uploadAttachment(file).then((id) => setAtts((a) => a.map((x) => (x.key === key ? { ...x, id: id ?? undefined, failed: !id } : x))));
    }
  };
  const uploading = atts.some((a) => !a.id && !a.failed);
  const readyAtts = atts.filter((a) => a.id);

  const send = async (raw?: string) => {
    const written = (raw ?? draft).trim();
    const text = raw === undefined ? withAttachments(written, readyAtts, t("attach.only")) : written;
    if (!text || sending || !ready || (raw === undefined && uploading)) return;
    setSending(true);
    try {
      const res = await post("/api/dashboard/chat", { text, timeZone: viewerTimeZone(), where: WHERE, ...(sessionId ? { session: sessionId } : {}) });
      if (res.ok) {
        const { turn, session } = (await res.json()) as { turn: TurnView; session: SessionView | null };
        setChat((c) => (c.turns.some((x) => x.id === turn.id) ? c : { ...c, turns: [...c.turns, turn] }));
        if (raw === undefined) {
          setDraft("");
          setAtts([]);
        }
        if (session && session.id !== sessionId) onCreated(session);
        else if (sessionId) onSent(sessionId);
      } else setFlash(res.status === 412 ? t("needSetup") : t("sendFailed"));
    } catch {
      setFlash(t("sendFailed"));
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };

  const decide = async (id: string, approve: boolean) => {
    const res = await post(`/api/meet/voice/confirmations/${id}`, { decision: approve ? "approve" : "reject" }).catch(() => null);
    if (!res?.ok) setFlash(t("expired"));
  };
  const cancel = (commandId: string) => void post(`/api/meet/voice/commands/${commandId}`, { action: "cancel" }).catch(() => null);
  const copy = async (turn: TurnView) => {
    try {
      await navigator.clipboard.writeText(turn.result ?? "");
      setCopied(turn.id);
      setTimeout(() => setCopied((c) => (c === turn.id ? null : c)), 1500);
    } catch {
      setFlash(t("copyFailed"));
    }
  };

  // The box grows with what's written (wrapped lines too), up to 40% of the screen, then scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const running = last && !isFinalTurn(last.status);
  const empty = chat.turns.length === 0;

  const composer = (
    <form
      className="w-full"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div
        className="rounded-3xl border border-line-strong bg-sheet px-2 py-2 shadow-sm focus-within:border-ink"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          addFiles([...e.dataTransfer.files]);
        }}
      >
        <PendingAttachments items={atts} onRemove={(key) => setAtts((a) => a.filter((x) => x.key !== key))} />
        <div className="flex items-end gap-1.5">
        <AttachButton disabled={!ready} onFiles={addFiles} />
        <textarea
          id="assistant-input"
          ref={input}
          rows={1}
          value={draft}
          maxLength={CHAT_TEXT_MAX}
          disabled={!ready}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (!files.length) return;
            e.preventDefault();
            addFiles(files);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={t("placeholder", { agent: agentName })}
          aria-label={t("placeholder", { agent: agentName })}
          className="max-h-[40vh] min-h-[24px] flex-1 resize-none self-center overflow-y-auto bg-transparent px-1 py-1.5 text-[15px] leading-relaxed text-ink outline-none placeholder:text-ink-mute"
        />
        {running && last?.commandId ? (
          <button type="button" onClick={() => cancel(last.commandId!)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ink text-sheet" aria-label={t("stop")} title={t("stop")}>
            <Square size={13} aria-hidden fill="currentColor" />
          </button>
        ) : (
          <button
            type="submit"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-primary-ink transition-opacity disabled:opacity-40"
            disabled={(!draft.trim() && !readyAtts.length) || uploading || sending || !ready}
            aria-label={t("send")}
          >
            {sending ? <Loader2 size={16} aria-hidden className="animate-spin" /> : <ArrowUp size={17} aria-hidden />}
          </button>
        )}
        </div>
      </div>
      <p role={flash ? "alert" : undefined} className={`mt-1.5 text-center text-[11.5px] ${flash ? "text-danger" : "text-ink-mute"}`}>
        {flash ?? t("footer")}
      </p>
    </form>
  );

  if (empty)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="mx-auto flex w-full max-w-3xl flex-col items-center gap-6 px-4 pt-[14vh] pb-8 sm:px-6">
          <div className="text-center">
            <h2 className="text-[28px] font-semibold tracking-tight text-balance text-ink">{t("hello", { agent: agentName })}</h2>
            <p className="mt-2 text-[14.5px] text-ink-soft">{ready ? t("intro") : t("setupIntro")}</p>
          </div>
          {ready ? (
            <>
              {composer}
              <ul className="grid w-full gap-2.5 sm:grid-cols-2">
                {SUGGESTIONS.map((k) => (
                  <li key={k}>
                    <button
                      type="button"
                      onClick={() => void send(t(`suggest.${k}.prompt`))}
                      className="flex w-full flex-col gap-0.5 rounded-xl border border-line bg-sheet px-4 py-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                    >
                      <span className="text-[13.5px] font-medium text-ink">{t(`suggest.${k}.title`)}</span>
                      <span className="text-[12.5px] text-ink-mute">{t(`suggest.${k}.prompt`)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <Link href="/settings/integrations" className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-[14px] font-medium text-primary-ink hover:bg-primary-hover">
              {t("setupCta")}
            </Link>
          )}
        </section>
      </div>
    );

  return (
    <>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <ol className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-6 sm:px-6" aria-live="polite">
          {chat.turns.map((turn, i) => {
            const live = !isFinalTurn(turn.status);
            const confirmations = chat.confirmations.filter((c) => c.commandId === turn.commandId);
            const latest = i === chat.turns.length - 1;
            return (
              <li key={turn.id} className="flex flex-col gap-4">
                <div
                  title={time.format(turn.createdAt)}
                  className="ml-12 max-w-[85%] self-end rounded-3xl bg-primary-soft px-4 py-2.5 text-[15px] whitespace-pre-wrap break-words text-ink"
                >
                  <MessageText text={turn.text} />
                </div>
                <div className="flex gap-3">
                  <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line bg-sheet text-ink-soft" aria-hidden>
                    <Bot size={14} />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-3">
                    {confirmations.map((c) => (
                      <div key={c.id} className="rounded-xl border border-[color-mix(in_oklab,var(--color-amber)_45%,transparent)] bg-sheet-muted px-4 py-3 text-[13.5px]">
                        <p className="font-medium text-ink">{t("wantsTo", { action: c.tool.replace(/_/g, " ") })}</p>
                        <p className="mt-0.5 text-[13px] break-words text-ink-soft">{c.summary}</p>
                        <div className="mt-2.5 flex justify-end gap-2">
                          <button type="button" onClick={() => decide(c.id, false)} className="inline-flex h-8 items-center gap-1 rounded-md border border-line px-3 text-[13px] font-medium text-ink-soft hover:bg-hover hover:text-ink">
                            <X size={14} aria-hidden />
                            {t("reject")}
                          </button>
                          <button type="button" onClick={() => decide(c.id, true)} className="inline-flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-[13px] font-medium text-primary-ink hover:bg-primary-hover">
                            <Check size={14} aria-hidden />
                            {t("approve")}
                          </button>
                        </div>
                      </div>
                    ))}
                    {live ? (
                      <div className="flex flex-col gap-1.5 pt-1 text-[13px] text-ink-mute">
                        {turn.steps
                          .filter((s) => s.kind === "tool")
                          .slice(-4)
                          .map((s, k) => (
                            <span key={`${s.at}-${k}`} className="truncate">
                              {s.text.replace(/^Using\s+/, "· ").replace(/^· (?:mcp__zentico__|zentico_)/, "· ")}
                            </span>
                          ))}
                        <span className="flex items-center gap-2">
                          <Loader2 size={14} aria-hidden className="animate-spin" />
                          {turn.status === "needs_confirmation" ? t("needsConfirmation") : turn.status === "queued" && !chat.bridge.connected ? t("waiting") : t("working")}
                        </span>
                      </div>
                    ) : turn.status === "done" ? (
                      <>
                        <Answer
                          text={turn.result ?? ""}
                          onAction={latest && !running ? (p) => void send(p) : undefined}
                          // After a rejected action, don't offer to redo it.
                          hideActions={turn.steps.some((s) => s.text.startsWith("Rejected by the user:"))}
                        />
                        <div className="-ml-1.5 flex gap-0.5 text-ink-mute">
                          <button type="button" onClick={() => void copy(turn)} aria-label={t("copy")} title={t("copy")} className="grid h-7 w-7 place-items-center rounded-md hover:bg-hover hover:text-ink">
                            {copied === turn.id ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                          </button>
                          {latest && !running && (
                            <button type="button" onClick={() => void send(turn.text)} aria-label={t("retry")} title={t("retry")} className="grid h-7 w-7 place-items-center rounded-md hover:bg-hover hover:text-ink">
                              <RotateCcw size={14} aria-hidden />
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center gap-2 pt-1">
                        <p className={`text-[13.5px] ${turn.status === "cancelled" ? "text-ink-mute" : "text-danger"}`}>
                          {turn.status === "cancelled" ? t("cancelled") : turn.result || t("failed")}
                        </p>
                        {latest && !running && (
                          <button type="button" onClick={() => void send(turn.text)} className="inline-flex items-center gap-1 text-[12.5px] text-ink-soft hover:text-ink">
                            <RotateCcw size={12} aria-hidden />
                            {t("retry")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="shrink-0 px-4 pb-3 sm:px-6">
        <div className="mx-auto w-full max-w-3xl">{composer}</div>
      </div>
    </>
  );
}
