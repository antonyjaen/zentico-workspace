"use client";

// The Assistant: a full-page chat with the user's agent over the whole workspace. Messages go
// through the same queue as the Widgets chat (marked as from the Assistant, so the prompt asks for
// generative UI); state arrives over the dashboard's SSE stream. Write actions wait for the
// user's Approve here.
import { ArrowUp, Check, Loader2, Square, Trash2, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CHAT_TEXT_MAX, isFinalTurn, type ChatState, type TurnView } from "../widgets/model";
import { viewerTimeZone } from "../widgets/widgets";
import { Answer } from "./Zui";

const WHERE = { app: "assistant", path: "/assistant" };
const post = (url: string, body: unknown, method = "POST") =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

const SUGGESTIONS = ["mail", "calendar", "tasks", "drive", "design", "meetings"] as const;

export function AssistantChat({ initial, ready, agentName }: { initial: ChatState; ready: boolean; agentName: string }) {
  const t = useTranslations("assistant");
  const locale = useLocale();
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  const [chat, setChat] = useState(initial);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const last = chat.turns[chat.turns.length - 1];

  useEffect(() => {
    const es = new EventSource("/api/dashboard/events");
    es.addEventListener("chat", (e) => {
      try {
        setChat(JSON.parse((e as MessageEvent<string>).data) as ChatState);
      } catch {
        // A malformed frame: the next one carries the full state again.
      }
    });
    return () => es.close();
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.turns.length, last?.status, last?.steps.length, last?.result]);

  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(id);
  }, [flash]);

  const send = async (raw?: string) => {
    const text = (raw ?? draft).trim();
    if (!text || sending || !ready) return;
    setSending(true);
    try {
      const res = await post("/api/dashboard/chat", { text, timeZone: viewerTimeZone(), where: WHERE });
      if (res.ok) {
        const { turn } = (await res.json()) as { turn: TurnView };
        setChat((c) => (c.turns.some((x) => x.id === turn.id) ? c : { ...c, turns: [...c.turns, turn] }));
        if (raw === undefined) setDraft("");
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
  const clear = async () => {
    setConfirmClear(false);
    await post("/api/dashboard/chat", undefined, "DELETE").catch(() => null);
    setChat((c) => ({ ...c, turns: [] }));
  };

  const running = last && !isFinalTurn(last.status);
  const empty = chat.turns.length === 0;

  return (
    <main className="sheet flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-8 sm:px-6">
          {empty ? (
            <section className="flex flex-col items-center gap-6 pt-[8vh] text-center">
              <div>
                <h1 className="text-[28px] font-semibold tracking-tight text-balance text-ink">{t("hello", { agent: agentName })}</h1>
                <p className="mt-2 text-[14.5px] text-ink-soft">{ready ? t("intro") : t("setupIntro")}</p>
              </div>
              {ready ? (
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
              ) : (
                <Link href="/settings/integrations" className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-[14px] font-medium text-primary-ink hover:bg-primary-hover">
                  {t("setupCta")}
                </Link>
              )}
            </section>
          ) : (
            <ol className="flex flex-col gap-8" aria-live="polite">
              {chat.turns.map((turn, i) => {
                const live = !isFinalTurn(turn.status);
                const confirmations = chat.confirmations.filter((c) => c.commandId === turn.commandId);
                const latest = i === chat.turns.length - 1;
                return (
                  <li key={turn.id} className="flex flex-col gap-3">
                    <div className="ml-10 self-end rounded-2xl rounded-br-md bg-primary-soft px-4 py-2.5 text-[14.5px] whitespace-pre-wrap text-ink">
                      {turn.text}
                      <span className="mt-0.5 block text-right text-[11px] text-ink-mute tabular-nums">{time.format(turn.createdAt)}</span>
                    </div>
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
                      <div className="flex flex-col gap-2 text-[13px] text-ink-mute">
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
                      <Answer text={turn.result ?? ""} onAction={latest && !running ? (p) => void send(p) : undefined} />
                    ) : (
                      <p className={`text-[13.5px] ${turn.status === "cancelled" ? "text-ink-mute" : "text-danger"}`}>
                        {turn.status === "cancelled" ? t("cancelled") : turn.result || t("failed")}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>

      <form
        className="shrink-0 px-4 pb-4 sm:px-6"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="mx-auto w-full max-w-3xl">
          <div className="flex items-end gap-2 rounded-2xl border border-line-strong bg-sheet px-4 py-3 shadow-sm focus-within:border-ink">
            <textarea
              ref={input}
              rows={Math.min(8, Math.max(1, draft.split("\n").length))}
              value={draft}
              maxLength={CHAT_TEXT_MAX}
              disabled={!ready}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={t("placeholder", { agent: agentName })}
              aria-label={t("placeholder", { agent: agentName })}
              className="max-h-52 min-h-[24px] flex-1 resize-none bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-mute"
            />
            {running && last?.commandId ? (
              <button type="button" onClick={() => cancel(last.commandId!)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ink text-sheet" aria-label={t("stop")} title={t("stop")}>
                <Square size={13} aria-hidden fill="currentColor" />
              </button>
            ) : (
              <button
                type="submit"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-primary-ink transition-opacity disabled:opacity-40"
                disabled={!draft.trim() || sending || !ready}
                aria-label={t("send")}
              >
                {sending ? <Loader2 size={16} aria-hidden className="animate-spin" /> : <ArrowUp size={17} aria-hidden />}
              </button>
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3 text-[11.5px] text-ink-mute">
            <span role={flash ? "alert" : undefined} className={flash ? "text-danger" : undefined}>
              {flash ?? t("footer")}
            </span>
            {!empty &&
              (confirmClear ? (
                <span className="flex items-center gap-2">
                  {t("clearConfirm")}
                  <button type="button" onClick={clear} className="font-medium text-danger hover:underline">
                    {t("clear")}
                  </button>
                  <button type="button" onClick={() => setConfirmClear(false)} className="hover:underline">
                    {t("keep")}
                  </button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirmClear(true)} className="inline-flex items-center gap-1 hover:text-ink">
                  <Trash2 size={12} aria-hidden />
                  {t("newChat")}
                </button>
              ))}
          </div>
        </div>
      </form>
    </main>
  );
}
