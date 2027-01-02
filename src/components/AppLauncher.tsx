"use client";

// The apps menu (top right): every app, with a pin to put it in the rail or take it out. Apps not
// pinned by default (Calendar, Drive, Meetings, Insights) open from here.
import { Grip, Pin } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { RAIL_APPS } from "./apps";
import { isPinned, pinApp, unpinApp } from "./rail";
import { useUiShell } from "./UiShell";
import { usePopover } from "./usePopover";

export function AppLauncher() {
  const t = useTranslations("apps");
  const tr = useTranslations("dashboard.rail");
  const { open, toggle, setOpen, ref } = usePopover();
  const { shell, refresh } = useUiShell();
  const [busy, setBusy] = useState<string | null>(null);

  const togglePin = async (id: string, pinned: boolean) => {
    setBusy(id);
    await (pinned ? unpinApp(shell, id) : pinApp(shell, id));
    refresh();
    setBusy(null);
  };

  return (
    <div ref={ref} className="relative">
      <button type="button" className="icon-btn" aria-label={t("launcher")} aria-expanded={open} aria-haspopup="menu" onClick={toggle}>
        <Grip size={20} aria-hidden />
      </button>
      {open && (
        <div role="menu" className="pop absolute top-12 right-0 z-50 w-[312px] p-3">
          <p className="px-2 pb-2 text-[11.5px] font-medium tracking-wide text-ink-mute uppercase">{t("launcher")}</p>
          <div className="grid grid-cols-3 gap-1">
            {RAIL_APPS.map(({ id, href, icon: Icon, color }) => {
              const pinned = isPinned(shell, id);
              return (
                <div key={id} className="group relative">
                  <Link
                    role="menuitem"
                    href={href}
                    onClick={() => setOpen(false)}
                    className="flex flex-col items-center gap-2 rounded-lg px-2 py-3 text-[12.5px] text-ink-soft transition-colors hover:bg-hover hover:text-ink"
                  >
                    <span className="grid h-10 w-10 place-items-center rounded-lg border border-line bg-sheet-muted" style={{ color }}>
                      <Icon size={19} aria-hidden />
                    </span>
                    {t(id)}
                  </Link>
                  <button
                    type="button"
                    disabled={busy === id}
                    onClick={() => void togglePin(id, pinned)}
                    aria-label={`${t(id)}: ${pinned ? tr("unpin") : tr("pin")}`}
                    title={pinned ? tr("unpin") : tr("pin")}
                    className={`absolute top-1 right-1 grid h-6 w-6 place-items-center rounded-md transition-opacity hover:bg-sheet focus-visible:opacity-100 disabled:opacity-40 ${
                      pinned ? "text-primary opacity-100" : "text-ink-mute opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <Pin size={13} aria-hidden className={pinned ? "fill-current" : undefined} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
