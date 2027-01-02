"use client";

// The domain ("tenant") being administered, with a menu to switch to another one on the mail server.
import { Check, ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { switchAdminDomainAction } from "./actions";

export function DomainSwitcher({ domain, domains, tab }: { domain: string; domains: string[]; tab: string }) {
  const t = useTranslations("admin.switcher");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (domains.length < 2) {
    return <span className="rounded-md border border-line bg-sheet-muted px-1.5 py-0.5 text-[11.5px] font-medium text-ink-mute">{domain}</span>;
  }

  const pick = (d: string) => {
    setOpen(false);
    if (d === domain) return;
    start(async () => {
      await switchAdminDomainAction(d);
      router.push(`/settings/admin?d=${encodeURIComponent(d)}&tab=${tab}`);
    });
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("label", { domain })}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong px-2.5 text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:opacity-60"
        disabled={pending}
      >
        {domain}
        <ChevronsUpDown size={14} aria-hidden className="text-ink-mute" />
      </button>
      {open && (
        <ul role="listbox" aria-label={t("list")} className="absolute left-0 z-20 mt-1 max-h-80 min-w-[14rem] overflow-y-auto rounded-xl border border-line bg-sheet py-1 shadow-lg">
          {domains.map((d, i) => (
            <li key={d} role="option" aria-selected={d === domain}>
              <button type="button" onClick={() => pick(d)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px] text-ink hover:bg-hover">
                <span className="flex-1 truncate">{d}</span>
                {i === 0 && <span className="text-[11.5px] text-ink-mute">{t("yours")}</span>}
                <Check size={15} aria-hidden className={d === domain ? "text-primary" : "invisible"} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
