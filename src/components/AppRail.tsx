"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useRef, useState, type CSSProperties } from "react";
import type { UiShell, UiShellApp } from "@/lib/ui/schema";
import { APPS, RAIL_APPS } from "./apps";
import { saveRail } from "./rail";
import { ChatUnreadBadge } from "./ChatUnreadBadge";
import { LogoMark } from "./Logo";
import { uiIcon } from "./uiIcons";
import { useUiShell } from "./UiShell";

const ITEM =
  "group relative flex w-full flex-col items-center gap-1 py-1.5 text-[11px] font-medium text-ink-mute transition-colors hover:text-ink aria-[current=page]:text-ink data-[drop=before]:before:absolute data-[drop=before]:before:inset-x-3 data-[drop=before]:before:-top-px data-[drop=before]:before:h-0.5 data-[drop=before]:before:rounded-full data-[drop=before]:before:bg-primary data-[drop=after]:after:absolute data-[drop=after]:after:inset-x-3 data-[drop=after]:after:-bottom-px data-[drop=after]:after:h-0.5 data-[drop=after]:after:rounded-full data-[drop=after]:after:bg-primary";

/** Rail width (px), per browser: drag its right edge. Narrow = icons only. */
const WIDTH_KEY = "zw_rail_width";
const WIDTH = { min: 56, max: 104, def: 72, labels: 66 };
const clampWidth = (w: number) => Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, w)));
const DRAG_MIME = "application/x-zentico-rail";
const ICON_BOX = "relative grid h-8 w-12 place-items-center rounded-lg transition-colors duration-150 group-hover:bg-hover group-aria-[current=page]:bg-primary-soft";

/** Rail apps (Zentico UI pages turned into apps): reorder / hide write ui.json through /api/ui. */
async function patchApps(shell: UiShell, ops: { pageId: string; key: "order" | "hidden"; value: number | boolean }[]) {
  const body = {
    action: "patch",
    ops: ops.map((o) => ({ op: "set", pointer: `/pages/${shell.pages.findIndex((p) => p.id === o.pageId)}/app/${o.key}`, value: o.value })),
  };
  if (body.ops.some((o) => o.pointer.includes("/-1/"))) return false;
  const res = await fetch("/api/ui", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  return !!res?.ok;
}

function AppMenu({ app, apps, x, y, onClose }: { app: UiShellApp; apps: UiShellApp[]; x: number; y: number; onClose: () => void }) {
  const t = useTranslations("dashboard.rail");
  const { shell, refresh } = useUiShell();
  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const i = apps.findIndex((a) => a.id === app.id);
  const move = async (to: number) => {
    const next = [...apps];
    const [it] = next.splice(i, 1);
    next.splice(to, 0, it);
    await patchApps(shell, next.map((a, k) => ({ pageId: a.pageId, key: "order" as const, value: k * 10 })));
    refresh();
  };
  const item = (label: string, fn: () => void, disabled = false) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => {
        onClose();
        fn();
      }}
      className="flex w-full rounded-md px-2.5 py-1.5 text-left text-[13px] text-ink hover:bg-hover disabled:opacity-40"
    >
      {label}
    </button>
  );
  return (
    <div role="menu" className="pop fixed z-50 w-48 p-1" style={{ left: x, top: y }} onPointerDown={(e) => e.stopPropagation()}>
      {item(t("moveUp"), () => void move(i - 1), i <= 0)}
      {item(t("moveDown"), () => void move(i + 1), i >= apps.length - 1)}
      {item(t("hide"), () => void patchApps(shell, [{ pageId: app.pageId, key: "hidden", value: true }]).then(refresh))}
    </div>
  );
}

export function AppRail() {
  const t = useTranslations("apps");
  const tr = useTranslations("dashboard.rail");
  const pathname = usePathname();
  const { shell, refresh } = useUiShell();
  const [menu, setMenu] = useState<{ app: UiShellApp; x: number; y: number } | null>(null);
  const [width, setWidth] = useState(WIDTH.def);
  const [drag, setDrag] = useState<{ from: number; over: number | null; after: boolean } | null>(null);
  // Shown right away while the new order saves, then replaced by the saved ui.json.
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null);
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      if (saved) setWidth(clampWidth(saved));
    } catch {
      // Storage blocked: default width.
    }
  }, []);
  const saveWidth = (w: number) => {
    try {
      localStorage.setItem(WIDTH_KEY, String(w));
    } catch {
      // Not persisted; the width still applies.
    }
  };
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const left = nav.current?.getBoundingClientRect().left ?? 0;
    let last = width;
    const move = (ev: PointerEvent) => {
      last = clampWidth(ev.clientX - left);
      setWidth(last);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      saveWidth(last);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  // ui.json shell.rail: order (built-ins and "app:<path>" custom apps), hidden, labels.
  const { hidden, labels: labelsPref } = shell.prefs.rail;
  const order = pendingOrder ?? shell.prefs.rail.order;
  const labels = labelsPref && width >= WIDTH.labels;
  const visible = shell.apps.filter((a) => !a.hidden && !hidden.includes(`app:${a.id}`));
  const placed = new Set(order.filter((r) => r.startsWith("app:")).map((r) => r.slice(4)));
  const apps = visible.filter((a) => !placed.has(a.id));
  const pinned = shell.pages.filter((p) => p.pinned && !shell.apps.some((a) => a.pageId === p.id));
  const builtin = (id: string) => APPS.find((a) => a.id === id);
  const head: ({ kind: "builtin"; app: (typeof APPS)[number] } | { kind: "app"; app: UiShellApp })[] = [];
  for (const ref of order) {
    if (hidden.includes(ref)) continue;
    const b = !ref.startsWith("app:") ? builtin(ref) : undefined;
    const a = ref.startsWith("app:") ? visible.find((x) => x.id === ref.slice(4)) : undefined;
    if (b) head.push({ kind: "builtin", app: b });
    else if (a) head.push({ kind: "app", app: a });
  }
  // Default-pinned apps not placed yet; the others join the rail only once pinned (added to order).
  for (const b of RAIL_APPS) if (b.pinned && !order.includes(b.id) && !hidden.includes(b.id)) head.push({ kind: "builtin", app: b });
  const label = (text: string) =>
    labels ? <span className="max-w-full truncate px-1">{text}</span> : <span className="sr-only">{text}</span>;
  const refOf = (e: (typeof head)[number]) => (e.kind === "app" ? `app:${e.app.id}` : e.app.id);

  /** Drag and drop to reorder the rail's main entries (built-in and custom apps). */
  const dragProps = (i: number) => ({
    draggable: true,
    "data-drop": drag && drag.over === i && drag.from !== i ? (drag.after ? "after" : "before") : undefined,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(DRAG_MIME, String(i));
      e.dataTransfer.effectAllowed = "move";
      setDrag({ from: i, over: null, after: false });
    },
    onDragOver: (e: React.DragEvent) => {
      if (!drag || !e.dataTransfer.types.includes(DRAG_MIME)) return;
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      if (drag.over !== i || drag.after !== after) setDrag({ ...drag, over: i, after });
    },
    onDragEnd: () => setDrag(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      if (!drag) return;
      const refs = head.map(refOf);
      const [moved] = refs.splice(drag.from, 1);
      let to = i + (drag.after ? 1 : 0);
      if (drag.from < to) to -= 1;
      refs.splice(to, 0, moved);
      setDrag(null);
      if (refs.join() === head.map(refOf).join()) return;
      setPendingOrder(refs);
      void saveRail(shell, { order: refs }).then(() => {
        refresh();
        setPendingOrder(null);
      });
    },
  });

  const customLink = (a: UiShellApp, i?: number) => {
    const Icon = uiIcon(a.icon);
    const href = `/x/${a.id}`;
    const active = pathname === href || pathname.startsWith(`${href}/`);
    const style: CSSProperties | undefined = active ? { color: a.color ?? "var(--color-accent)" } : undefined;
    return (
      <Link
        key={`a-${a.id}`}
        href={href}
        aria-current={active ? "page" : undefined}
        className={ITEM}
        title={a.name}
        {...(i != null ? dragProps(i) : {})}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ app: a, x: e.clientX, y: e.clientY });
        }}
      >
        <span className={ICON_BOX}>
          <Icon size={19} strokeWidth={active ? 2.2 : 1.8} style={style} aria-hidden />
        </span>
        {label(a.name)}
      </Link>
    );
  };

  return (
    <nav ref={nav} aria-label={t("launcher")} style={{ width }} className="relative hidden shrink-0 flex-col items-center gap-0.5 overflow-y-auto py-3 md:flex">
      <Link href="/" className="mb-4 rounded-lg p-1" aria-label="Zentico Workspace">
        <LogoMark size={30} />
      </Link>
      {head.map((entry, i) => {
        if (entry.kind === "app") return customLink(entry.app, i);
        const { id, href, icon: Icon, color, match = [] } = entry.app;
        // Pinned dashboard pages get their own entry: the Dashboard entry isn't "current" on them.
        const onPinned = pinned.some((p) => pathname === `/widgets/${p.id}`);
        const active = [href, ...match].some((p) => pathname === p || pathname.startsWith(`${p}/`)) && !(id === "widgets" && onPinned);
        return (
          <Fragment key={id}>
            <Link href={href} aria-current={active ? "page" : undefined} className={ITEM} title={`${t(id)} · ${tr("dragHint")}`} {...dragProps(i)}>
              <span className={ICON_BOX}>
                {id === "chat" && <ChatUnreadBadge />}
                <Icon size={19} strokeWidth={active ? 2.2 : 1.8} style={active ? { color } : undefined} aria-hidden />
              </span>
              {label(t(id))}
            </Link>
          </Fragment>
        );
      })}
      {(pinned.length > 0 || apps.length > 0) && <span aria-hidden className="my-1.5 h-px w-8 bg-line" />}
      {pinned.map((p) => {
        const Icon = uiIcon(p.icon);
        const href = `/widgets/${p.id}`;
        const active = pathname === href;
        return (
          <Link key={`p-${p.id}`} href={href} aria-current={active ? "page" : undefined} className={ITEM} title={p.title}>
            <span className={ICON_BOX}>
              <Icon size={19} strokeWidth={active ? 2.2 : 1.8} style={active ? { color: "var(--color-accent)" } : undefined} aria-hidden />
            </span>
            {label(p.title)}
          </Link>
        );
      })}
      {apps.map((a) => customLink(a))}
      {menu && <AppMenu app={menu.app} apps={apps} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={tr("resize")}
        title={tr("resize")}
        tabIndex={0}
        aria-valuemin={WIDTH.min}
        aria-valuemax={WIDTH.max}
        aria-valuenow={width}
        onPointerDown={onResizeDown}
        onDoubleClick={() => {
          setWidth(WIDTH.def);
          saveWidth(WIDTH.def);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const next = clampWidth(width + (e.key === "ArrowRight" ? 8 : -8));
          setWidth(next);
          saveWidth(next);
        }}
        className="group absolute inset-y-0 right-0 z-10 flex w-2 cursor-col-resize justify-center outline-none"
      >
        <span className="h-full w-px bg-transparent transition-colors group-hover:bg-line-strong group-focus-visible:bg-primary" />
      </div>
    </nav>
  );
}
