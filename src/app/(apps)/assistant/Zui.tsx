"use client";

// Generative UI for the Assistant's answers: markdown with ```zui blocks (one JSON object each, see
// lib/assistant/prompt.ts). Blocks are data, never markup: every field is checked and drawn with
// our own components; links must be workspace paths or https; anything malformed shows as text.
import { AlertTriangle, CalendarDays, Check, CheckCircle2, ChevronRight, CornerDownRight, Copy, Eye, Info, KeyRound, OctagonAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { renderMarkdown } from "@/app/(apps)/docs/md/[fileId]/markdown";

const MAX_ITEMS = 50;
const str = (v: unknown, max = 300) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const arr = (v: unknown) => (Array.isArray(v) ? v.slice(0, MAX_ITEMS) : []);
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Workspace paths ("/mail/…") or https URLs only. */
function safeHref(v: unknown): string | null {
  const h = str(v, 2000).trim();
  if (/^\/(?!\/)[^\s\\]*$/.test(h)) return h;
  try {
    const u = new URL(h);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

type Segment = { kind: "md"; text: string } | { kind: "zui"; block: Record<string, unknown> };

export function parseAnswer(text: string): Segment[] {
  const out: Segment[] = [];
  const re = /```zui[^\n]*\n([\s\S]*?)```/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: "md", text: text.slice(last, m.index) });
    last = re.lastIndex;
    try {
      const block = JSON.parse(m[1]);
      if (block && typeof block === "object" && typeof block.type === "string") out.push({ kind: "zui", block });
      else out.push({ kind: "md", text: m[0] });
    } catch {
      out.push({ kind: "md", text: "```\n" + m[1] + "```" });
    }
  }
  if (last < text.length) out.push({ kind: "md", text: text.slice(last) });
  return out.filter((s) => s.kind === "zui" || s.text.trim());
}

const CARD = "rounded-xl border border-line bg-sheet";

function Title({ children }: { children: ReactNode }) {
  return <p className="mb-2 text-[12.5px] font-semibold tracking-wide text-ink-soft uppercase">{children}</p>;
}

const noop = () => () => {};
/** This page's origin after hydration ("" while rendering on the server). */
const useOrigin = () => useSyncExternalStore(noop, () => window.location.origin, () => "");

function MaybeLink({ href: raw, className, children }: { href: string | null; className: string; children: ReactNode }) {
  const origin = useOrigin();
  // Links into this workspace (tools return absolute urls) open in place, not in a new tab.
  const href = raw && origin && raw.startsWith(`${origin}/`) ? raw.slice(origin.length) : raw;
  if (!href) return <div className={className}>{children}</div>;
  // App pages navigate client-side; /api/ links (file downloads) need a real request.
  if (href.startsWith("/") && !href.startsWith("/api/"))
    return (
      <Link href={href} className={`${className} transition-colors hover:bg-hover`}>
        {children}
      </Link>
    );
  return (
    <a href={href} {...(href.startsWith("/") ? {} : { target: "_blank", rel: "noopener noreferrer" })} className={`${className} transition-colors hover:bg-hover`}>
      {children}
    </a>
  );
}

function Stats({ b }: { b: Record<string, unknown> }) {
  const items = arr(b.items).map(obj).slice(0, 6);
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
      {items.map((it, i) => (
        <div key={i} className={`${CARD} flex flex-col gap-1 px-3.5 py-3`}>
          <span className="text-[12px] font-medium text-ink-soft">{str(it.label, 60)}</span>
          <span className="text-[24px] leading-tight font-semibold text-ink tabular-nums">{str(it.value, 30)}</span>
          {str(it.hint) && <span className="text-[11.5px] text-ink-mute">{str(it.hint, 80)}</span>}
        </div>
      ))}
    </div>
  );
}

function List({ b }: { b: Record<string, unknown> }) {
  const items = arr(b.items).map(obj);
  return (
    <div>
      {str(b.title) && <Title>{str(b.title, 80)}</Title>}
      <ul className={`${CARD} divide-y divide-line overflow-hidden`}>
        {items.map((it, i) => {
          const href = safeHref(it.href);
          return (
            <li key={i}>
              <MaybeLink href={href} className="flex items-center gap-3 px-3.5 py-2.5">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13.5px] font-medium text-ink">{str(it.title, 200)}</span>
                  {str(it.subtitle) && <span className="truncate text-[12.5px] text-ink-mute">{str(it.subtitle, 300)}</span>}
                </span>
                {str(it.badge) && <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary-soft-ink">{str(it.badge, 24)}</span>}
                {str(it.meta) && <span className="shrink-0 text-[12px] text-ink-mute tabular-nums">{str(it.meta, 40)}</span>}
                {href && <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-mute" />}
              </MaybeLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Table({ b }: { b: Record<string, unknown> }) {
  const columns = arr(b.columns).map((c) => str(c, 60)).slice(0, 8);
  const rows = arr(b.rows).map((r) => arr(r).map((c) => str(c, 200)).slice(0, columns.length || 8));
  return (
    <div>
      {str(b.title) && <Title>{str(b.title, 80)}</Title>}
      <div className={`${CARD} overflow-x-auto`}>
        <table className="w-full text-left text-[13px]">
          {columns.length > 0 && (
            <thead className="border-b border-line text-[12px] text-ink-mute">
              <tr>
                {columns.map((c, i) => (
                  <th key={i} className="px-3.5 py-2 font-medium whitespace-nowrap">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody className="divide-y divide-line">
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j} className={`px-3.5 py-2 align-top ${j === 0 ? "font-medium text-ink" : "text-ink-soft"}`}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Cards({ b }: { b: Record<string, unknown> }) {
  const items = arr(b.items).map(obj).slice(0, 12);
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {items.map((it, i) => (
        <MaybeLink key={i} href={safeHref(it.href)} className={`${CARD} flex flex-col gap-1.5 p-3.5`}>
          <span className="flex items-start justify-between gap-2">
            <span className="text-[14px] font-medium text-ink">{str(it.title, 160)}</span>
            {str(it.badge) && <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary-soft-ink">{str(it.badge, 24)}</span>}
          </span>
          {str(it.body) && <span className="text-[12.5px] leading-relaxed text-ink-soft">{str(it.body, 600)}</span>}
          {str(it.meta) && <span className="text-[12px] text-ink-mute">{str(it.meta, 80)}</span>}
        </MaybeLink>
      ))}
    </div>
  );
}

function Events({ b }: { b: Record<string, unknown> }) {
  const locale = useLocale();
  const day = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  const items = arr(b.items).map(obj);
  return (
    <div>
      {str(b.title) && <Title>{str(b.title, 80)}</Title>}
      <ul className={`${CARD} divide-y divide-line overflow-hidden`}>
        {items.map((it, i) => {
          const start = Date.parse(str(it.start, 40));
          const end = Date.parse(str(it.end, 40));
          const ok = Number.isFinite(start);
          return (
            <li key={i}>
              <MaybeLink href={safeHref(it.href)} className="flex items-center gap-3 px-3.5 py-2.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary-soft-ink">
                  <CalendarDays size={16} aria-hidden />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13.5px] font-medium text-ink">{str(it.title, 200)}</span>
                  <span className="truncate text-[12.5px] text-ink-mute">
                    {ok ? `${day.format(start)} · ${time.format(start)}${Number.isFinite(end) ? `–${time.format(end)}` : ""}` : str(it.start, 40)}
                    {str(it.where) ? ` · ${str(it.where, 120)}` : ""}
                  </span>
                </span>
              </MaybeLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Chart({ b }: { b: Record<string, unknown> }) {
  const items = arr(b.items)
    .map(obj)
    .map((it) => ({ label: str(it.label, 60), value: Number(it.value) }))
    .filter((it) => Number.isFinite(it.value))
    .slice(0, 20);
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  return (
    <div className={`${CARD} p-3.5`}>
      {str(b.title) && <Title>{str(b.title, 80)}</Title>}
      <ul className="flex flex-col gap-2">
        {items.map((it, i) => (
          <li key={i} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-[12.5px]">
            <span className="truncate text-ink-soft">{it.label}</span>
            <span className="h-2.5 overflow-hidden rounded-full bg-sheet-muted">
              <span className="block h-full rounded-full bg-primary" style={{ width: `${(Math.abs(it.value) / max) * 100}%` }} />
            </span>
            <span className="text-ink tabular-nums">{it.value.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const TONES = {
  info: { icon: Info, cls: "border-line bg-sheet-muted text-ink" },
  success: { icon: CheckCircle2, cls: "border-[color-mix(in_oklab,var(--color-signal)_40%,transparent)] bg-[color-mix(in_oklab,var(--color-signal)_8%,transparent)] text-ink" },
  warning: { icon: AlertTriangle, cls: "border-[color-mix(in_oklab,var(--color-amber)_45%,transparent)] bg-[color-mix(in_oklab,var(--color-amber)_8%,transparent)] text-ink" },
  danger: { icon: OctagonAlert, cls: "border-[color-mix(in_oklab,var(--color-danger)_45%,transparent)] bg-[color-mix(in_oklab,var(--color-danger)_8%,transparent)] text-ink" },
} as const;

function Callout({ b }: { b: Record<string, unknown> }) {
  const tone = TONES[str(b.tone, 10) as keyof typeof TONES] ?? TONES.info;
  const Icon = tone.icon;
  return (
    <div className={`flex gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] ${tone.cls}`}>
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        {str(b.title) && <p className="font-medium">{str(b.title, 120)}</p>}
        <p className="leading-relaxed text-ink-soft">{str(b.text, 800)}</p>
      </div>
    </div>
  );
}

function Actions({ b, onAction }: { b: Record<string, unknown>; onAction?: (prompt: string) => void }) {
  const t = useTranslations("assistant");
  const items = arr(b.items)
    .map(obj)
    .map((it) => ({ label: str(it.label, 60), prompt: str(it.prompt, 500) }))
    .filter((it) => it.label && it.prompt)
    .slice(0, 4);
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((it, i) => (
        <button
          key={i}
          type="button"
          disabled={!onAction}
          onClick={() => onAction?.(it.prompt)}
          title={t("suggestionSends", { prompt: it.prompt })}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line-strong bg-sheet px-3 py-1.5 text-[13px] text-ink transition-colors hover:bg-hover disabled:opacity-60"
        >
          <CornerDownRight size={14} aria-hidden className="text-ink-mute" />
          {it.label}
        </button>
      ))}
    </div>
  );
}

/** A temporary password from the admin tools: revealed once, on click, to the admin who asked. */
function Secret({ b }: { b: Record<string, unknown> }) {
  const t = useTranslations("assistant.secret");
  const id = str(b.id, 40);
  const [state, setState] = useState<{ kind: "idle" | "loading" | "gone" } | { kind: "shown"; secret: string }>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const reveal = async () => {
    setState({ kind: "loading" });
    const res = await fetch(`/api/admin/secrets/${id}`, { method: "POST" }).catch(() => null);
    if (!res?.ok) return setState({ kind: "gone" });
    const { secret } = (await res.json()) as { secret: string };
    setState({ kind: "shown", secret });
  };
  return (
    <div className={`${CARD} flex flex-col gap-2 p-3.5`}>
      <p className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
        <KeyRound size={15} aria-hidden className="text-ink-soft" />
        {str(b.label, 200) || t("label")}
      </p>
      {state.kind === "shown" ? (
        <>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 rounded-md bg-sheet-muted px-3 py-2 font-mono text-[15px] tracking-wide break-all text-ink select-all">{state.secret}</code>
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(state.secret).then(() => setCopied(true))}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-line text-ink-soft hover:bg-hover hover:text-ink"
              aria-label={t("copy")}
              title={t("copy")}
            >
              {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            </button>
          </div>
          <p className="text-[12.5px] text-ink-mute">{t("shownHint")}</p>
        </>
      ) : state.kind === "gone" ? (
        <p className="text-[12.5px] text-ink-mute">{t("gone")}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={state.kind === "loading"}
            onClick={() => void reveal()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-[13px] font-medium text-primary-ink hover:bg-primary-hover disabled:opacity-60"
          >
            <Eye size={14} aria-hidden />
            {t("reveal")}
          </button>
          <span className="text-[12.5px] text-ink-mute">{t("once")}</span>
        </div>
      )}
    </div>
  );
}

/** Images, audio and video the assistant made (saved in Drive), shown and played inline. */
function Media({ b }: { b: Record<string, unknown> }) {
  const items = (Array.isArray(b.items) ? b.items : [])
    .map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : null))
    .filter((x): x is Record<string, unknown> => !!x && /^[A-Za-z0-9_-]{1,255}$/.test(String(x.id ?? "")))
    .slice(0, 10)
    .map((x) => ({ kind: String(x.kind), id: String(x.id), name: str(x.name, 200) }));
  if (!items.length) return null;
  const src = (id: string) => `/api/drive/file/${encodeURIComponent(id)}`;
  const images = items.filter((i) => i.kind === "image");
  return (
    <div className="flex flex-col gap-2">
      {images.length > 0 && (
        <div className={`grid gap-2 ${images.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
          {images.map((i) => (
            <a key={i.id} href={src(i.id)} target="_blank" rel="noreferrer" title={i.name} className="block overflow-hidden rounded-xl border border-line">
              {/* eslint-disable-next-line @next/next/no-img-element -- a Drive file behind the auth proxy */}
              <img src={src(i.id)} alt={i.name} className="max-h-[480px] w-full bg-sheet-muted object-contain" />
            </a>
          ))}
        </div>
      )}
      {items
        .filter((i) => i.kind === "video")
        .map((i) => (
          <video key={i.id} src={src(i.id)} controls playsInline preload="metadata" className="max-h-[480px] w-full rounded-xl border border-line bg-black" />
        ))}
      {items
        .filter((i) => i.kind === "audio")
        .map((i) => (
          <div key={i.id} className="flex flex-col gap-1 rounded-xl border border-line bg-sheet-muted px-3 py-2">
            <span className="truncate text-[12.5px] text-ink-mute">{i.name}</span>
            <audio src={src(i.id)} controls preload="metadata" className="w-full" />
          </div>
        ))}
    </div>
  );
}

function Block({ b, onAction, hideActions }: { b: Record<string, unknown>; onAction?: (prompt: string) => void; hideActions?: boolean }) {
  switch (b.type) {
    case "stats":
      return <Stats b={b} />;
    case "list":
      return <List b={b} />;
    case "table":
      return <Table b={b} />;
    case "cards":
      return <Cards b={b} />;
    case "events":
      return <Events b={b} />;
    case "chart":
      return <Chart b={b} />;
    case "callout":
      return <Callout b={b} />;
    case "actions":
      return hideActions ? null : <Actions b={b} onAction={onAction} />;
    case "secret":
      return <Secret b={b} />;
    case "media":
      return <Media b={b} />;
    default:
      return null;
  }
}

/** An answer: prose and UI blocks in order. `onAction` sends a suggestion's prompt (latest answer only). */
export function Answer({ text, onAction, hideActions }: { text: string; onAction?: (prompt: string) => void; hideActions?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 text-[14.5px] leading-relaxed text-ink">
      {parseAnswer(text).map((s, i) => (s.kind === "md" ? <div key={i}>{renderMarkdown(s.text)}</div> : <Block key={i} b={s.block} onAction={onAction} hideActions={hideActions} />))}
    </div>
  );
}
