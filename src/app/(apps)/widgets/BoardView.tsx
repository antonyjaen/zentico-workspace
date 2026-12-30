"use client";

// Live, view-only Excalidraw canvas for the Dashboard's whiteboard component (client only: loaded
// with next/dynamic, ssr: false, like the Docs and meeting canvases). Each new copy of the file's
// elements is merged with Excalidraw's own reconcileElements (higher version wins) and applied
// without resetting the view, so shapes the agent draws appear in place instead of the board
// reloading; when something new appears the view glides to it.
import "@excalidraw/excalidraw/index.css";
import { CaptureUpdateAction, Excalidraw, reconcileElements, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect, useMemo, useRef } from "react";

type SceneElements = Parameters<typeof reconcileElements>[0];
type RemoteElements = Parameters<typeof reconcileElements>[1];
type Restorable = Parameters<typeof restoreElements>[0];
type El = { id: string; version?: number; isDeleted?: boolean };

const restore = (els: unknown[]) => restoreElements(els as Restorable, null, { refreshDimensions: false, repairBindings: true });

export default function BoardView({ elements, theme, langCode }: { elements: unknown[]; theme: "light" | "dark"; langCode: string }) {
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  /** id → version last applied (to tell what's new). */
  const seen = useRef(new Map<string, number>());

  const initial = useMemo(() => {
    for (const e of elements as El[]) seen.current.set(e.id, Number(e.version ?? 0));
    return restore((elements as El[]).filter((e) => !e.isDeleted));
    // Read once: later copies are merged in below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const changed = (elements as El[]).filter((e) => Number(e.version ?? 0) > (seen.current.get(e.id) ?? -1));
    // Elements gone from the file (rewritten without them) leave the view too.
    const present = new Set((elements as El[]).map((e) => e.id));
    const removed = a.getSceneElementsIncludingDeleted().filter((e) => !e.isDeleted && !present.has(e.id));
    if (!changed.length && !removed.length) return;
    const merged = reconcileElements(a.getSceneElementsIncludingDeleted() as SceneElements, restore(changed) as unknown as RemoteElements, a.getAppState());
    const gone = new Set(removed.map((e) => e.id));
    a.updateScene({
      elements: gone.size ? merged.map((e) => (gone.has(e.id) ? { ...e, isDeleted: true } : e)) : merged,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    for (const e of changed) seen.current.set(e.id, Number(e.version ?? 0));
    const fresh = changed.filter((e) => !e.isDeleted).map((e) => e.id);
    if (fresh.length) {
      const now = a.getSceneElements().filter((e) => fresh.includes(e.id));
      if (now.length) a.scrollToContent(now, { animate: true, duration: 400, fitToViewport: false });
    }
  }, [elements]);

  return (
    <Excalidraw
      excalidrawAPI={(a) => {
        api.current = a;
      }}
      initialData={{ elements: initial, appState: { collaborators: new Map() }, scrollToContent: true }}
      theme={theme}
      langCode={langCode}
      viewModeEnabled
      zenModeEnabled
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false, saveAsImage: false, clearCanvas: false, changeViewBackgroundColor: false } }}
    />
  );
}
