"use client";

// Shared pieces of Settings → Administration.
import { Check, Copy, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { AdminResult } from "./actions";

export const inputClass =
  "h-9 w-full rounded-lg border border-line-strong bg-sheet px-3 text-[14px] text-ink placeholder:text-ink-mute focus:border-ink focus:outline-none";
export const primaryBtn =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13.5px] font-medium text-primary-ink transition-colors hover:bg-primary-hover disabled:opacity-60";
export const secondaryBtn =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line-strong px-3.5 text-[13.5px] text-ink-soft transition-colors hover:bg-hover hover:text-ink disabled:opacity-60";
export const dangerBtn =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-danger/40 px-3.5 text-[13.5px] text-danger transition-colors hover:bg-danger/10 disabled:opacity-60";

export function Badge({ tone, children }: { tone: "on" | "off" | "warn" | "muted"; children: React.ReactNode }) {
  const cls = {
    on: "border-signal/40 bg-signal/10 text-signal",
    off: "border-amber/40 bg-amber/10 text-amber",
    warn: "border-danger/30 bg-danger/10 text-danger",
    muted: "border-line bg-sheet-muted text-ink-mute",
  }[tone];
  return <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11.5px] font-medium whitespace-nowrap ${cls}`}>{children}</span>;
}

export function formatBytes(n: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 }).format(v)} ${units[i]}`;
}

/** Runs an admin action with a pending state and a translated error; refreshes the page on success. */
export function useAdminAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = <T extends object>(fn: () => Promise<AdminResult<T>>, onOk?: (r: { ok: true } & T) => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        setError(null);
        onOk?.(r);
        router.refresh();
      } else setError(r.error);
    });
  return { pending, error, setError, run };
}

export function ErrorText({ code }: { code: string | null }) {
  const t = useTranslations("admin.errors");
  if (!code) return null;
  return (
    <p role="alert" className="text-[13px] text-danger">
      {t.has(code) ? t(code) : t("failed")}
    </p>
  );
}

/** A temporary password shown once to the admin, with copy. */
export function PasswordOnce({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  const t = useTranslations("admin.password");
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the password stays visible to copy by hand */
    }
  };
  return (
    <div role="status" className="rounded-xl border border-signal/40 bg-signal/5 px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13.5px] text-ink">{t("title", { email })}</p>
        <button type="button" onClick={onClose} className="icon-btn -mt-1 -mr-2 h-8 w-8" aria-label={t("close")} title={t("close")}>
          <X size={15} aria-hidden />
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="rounded-lg border border-line bg-sheet px-3 py-1.5 font-mono text-[15px] tracking-wide text-ink select-all">{password}</code>
        <button type="button" onClick={copy} className={secondaryBtn}>
          {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
          {copied ? t("copied") : t("copy")}
        </button>
      </div>
      <p className="mt-2 text-[12.5px] leading-relaxed text-ink-mute">{t("hint")}</p>
    </div>
  );
}

/** Asks to type the address before a permanent delete. */
export function ConfirmDelete({
  id,
  address,
  body,
  pending,
  onConfirm,
  onCancel,
}: {
  id: string;
  address: string;
  body: string;
  pending: boolean;
  onConfirm: (typed: string) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("admin.delete");
  const [typed, setTyped] = useState("");
  return (
    <form
      className="flex flex-col gap-2 rounded-xl border border-danger/30 bg-danger/5 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(typed);
      }}
    >
      <p className="text-[13.5px] leading-relaxed text-ink">{body}</p>
      <label htmlFor={id} className="text-[12.5px] text-ink-mute">
        {t("typeToConfirm", { address })}
      </label>
      <input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} className={inputClass} autoComplete="off" spellCheck={false} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={dangerBtn} disabled={pending || typed.trim().toLowerCase() !== address.toLowerCase()}>
          {t("confirm")}
        </button>
        <button type="button" className={secondaryBtn} onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

/** Editable list of addresses (aliases, recipients) as chips with an add field. */
export function AddressList({
  id,
  label,
  values,
  placeholder,
  suffix,
  pending,
  onSave,
}: {
  id: string;
  label: string;
  values: string[];
  placeholder: string;
  /** Appended to a bare local part (e.g. "@zentico.dev" for aliases). */
  suffix?: string;
  pending: boolean;
  onSave: (next: string[]) => void;
}) {
  const t = useTranslations("admin");
  const [draft, setDraft] = useState("");
  const add = () => {
    const v = draft.trim().toLowerCase();
    if (!v) return;
    const addr = suffix && !v.includes("@") ? `${v}${suffix}` : v;
    if (!values.includes(addr)) onSave([...values, addr]);
    setDraft("");
  };
  return (
    <div>
      <label htmlFor={id} className="text-[12.5px] font-medium text-ink-soft">
        {label}
      </label>
      {values.length > 0 && (
        <ul className="mt-1.5 flex flex-wrap gap-1.5">
          {values.map((v) => (
            <li key={v} className="inline-flex items-center gap-1 rounded-md border border-line bg-sheet-muted py-0.5 pr-0.5 pl-2 text-[12.5px] text-ink">
              {v}
              <button
                type="button"
                disabled={pending}
                onClick={() => onSave(values.filter((x) => x !== v))}
                className="icon-btn h-6 w-6"
                aria-label={t("remove", { value: v })}
                title={t("remove", { value: v })}
              >
                <X size={13} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1.5 flex gap-2">
        <input
          id={id}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          className={inputClass}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="button" className={secondaryBtn} disabled={pending || !draft.trim()} onClick={add}>
          {t("add")}
        </button>
      </div>
    </div>
  );
}
