"use client";

// Top-left tenant switcher: the email domain you're working in, like switching teams. Picking a
// domain where you have a signed-in account makes that account active (the whole workspace moves
// to that tenant); admins also see the server's other domains, which open in Administration. On
// the Administration pages it switches the domain administered and keeps the current tab.
import { Check, ChevronsUpDown, Plus, Shield } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { AccountSummary } from "@/lib/auth";

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

export function TenantSwitcher({ accounts, adminDomains }: { accounts: AccountSummary[]; adminDomains: string[] }) {
  const t = useTranslations("topbar.tenant");
  const pathname = usePathname();
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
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

  const inAdmin = pathname.startsWith("/settings/admin");
  const active = accounts.find((a) => a.active) ?? accounts[0];
  const activeDomain = active ? domainOf(active.email) : "";
  const adminDomain = inAdmin ? (params.get("d")?.toLowerCase() ?? activeDomain) : null;
  const current = adminDomain && adminDomains.includes(adminDomain) ? adminDomain : activeDomain;

  // One entry per domain: the most recently used own (non-delegated) account signed in there.
  const byDomain = new Map<string, AccountSummary>();
  for (const a of accounts) {
    if (a.account) continue;
    const d = domainOf(a.email);
    if (!byDomain.has(d)) byDomain.set(d, a);
  }
  const signedIn = [...byDomain.keys()];
  const adminOnly = adminDomains.filter((d) => !byDomain.has(d));
  // Admins always get it (to add a domain); others only when signed in on several domains.
  if (!adminDomains.length && signedIn.length < 2) return null;

  const tab = params.get("tab");
  const adminHref = (d: string) => `/settings/admin?d=${encodeURIComponent(d)}${tab ? `&tab=${encodeURIComponent(tab)}` : ""}`;
  const itemClass = "flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px] text-ink hover:bg-hover";
  const mark = (d: string) => <Check size={15} aria-hidden className={`shrink-0 ${d === current ? "text-primary" : "invisible"}`} />;

  return (
    <div ref={ref} className="relative hidden shrink-0 sm:block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("label", { domain: current })}
        className="inline-flex h-9 max-w-[14rem] items-center gap-1.5 rounded-lg px-2.5 text-[13.5px] font-medium text-ink transition-colors hover:bg-hover"
      >
        <span className="truncate">{current}</span>
        <ChevronsUpDown size={14} aria-hidden className="shrink-0 text-ink-mute" />
      </button>
      {open && (
        <div role="menu" className="absolute left-0 z-50 mt-1 max-h-[min(420px,70dvh)] min-w-[16rem] overflow-y-auto rounded-xl border border-line bg-sheet py-1 shadow-lg">
          <p className="px-3 pt-1.5 pb-1 text-[11.5px] font-medium tracking-wide text-ink-mute uppercase">{t("yours")}</p>
          {signedIn.map((d) => {
            const a = byDomain.get(d)!;
            const body = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{d}</span>
                  <span className="block truncate text-[12px] text-ink-mute">{a.email}</span>
                </span>
                {mark(d)}
              </>
            );
            // In Administration every domain is a page of its own; elsewhere it's the account that changes.
            if (inAdmin && adminDomains.includes(d)) {
              return (
                <Link key={d} role="menuitem" href={adminHref(d)} onClick={() => setOpen(false)} className={itemClass}>
                  {body}
                </Link>
              );
            }
            if (d === activeDomain) {
              return (
                <button key={d} type="button" role="menuitem" onClick={() => setOpen(false)} className={itemClass}>
                  {body}
                </button>
              );
            }
            return (
              <form key={d} action="/api/auth/switch" method="post">
                <input type="hidden" name="slot" value={a.slot} />
                <input type="hidden" name="returnTo" value={pathname} />
                <button type="submit" role="menuitem" className={itemClass}>
                  {body}
                </button>
              </form>
            );
          })}
          {adminOnly.length > 0 && (
            <>
              <p className="mt-1 border-t border-line px-3 pt-2.5 pb-1 text-[11.5px] font-medium tracking-wide text-ink-mute uppercase">{t("adminOnly")}</p>
              {adminOnly.map((d) => (
                <Link key={d} role="menuitem" href={adminHref(d)} onClick={() => setOpen(false)} className={itemClass}>
                  <Shield size={14} aria-hidden className="shrink-0 text-ink-mute" />
                  <span className="min-w-0 flex-1 truncate">{d}</span>
                  {mark(d)}
                </Link>
              ))}
            </>
          )}
          {adminDomains.length > 0 && (
            <Link role="menuitem" href="/settings/admin?add=1" onClick={() => setOpen(false)} className={`${itemClass} mt-1 border-t border-line pt-2.5`}>
              <Plus size={15} aria-hidden className="shrink-0 text-ink-mute" />
              <span className="flex-1">{t("add")}</span>
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
