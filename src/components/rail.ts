// The rail's saved layout (ui.json shell.rail): order of entries (built-in ids and "app:<id>") and
// hidden built-ins. Shared by the rail (drag to reorder) and the apps menu (pin / unpin).
import type { UiShell } from "@/lib/ui/schema";
import { RAIL_APPS } from "./apps";

/** Saves part of shell.rail, keeping the rest (labels, the other list). */
export async function saveRail(shell: UiShell, patch: { order?: string[]; hidden?: string[] }): Promise<boolean> {
  const rail = { ...shell.prefs.rail, ...patch };
  const post = (ops: unknown[]) =>
    fetch("/api/ui", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "patch", ops }) })
      .then((r) => r.ok)
      .catch(() => false);
  // ui.json may not have a "shell" object yet: then create it with just the rail.
  return (await post([{ op: "set", pointer: "/shell/rail", value: rail }])) || (await post([{ op: "set", pointer: "/shell", value: { rail } }]));
}

const builtin = (id: string) => RAIL_APPS.find((a) => a.id === id);

/** Whether a built-in app shows in the rail: placed in the order, or pinned by default; never when hidden. */
export function isPinned(shell: UiShell, id: string): boolean {
  const { order, hidden } = shell.prefs.rail;
  if (hidden.includes(id)) return false;
  return order.includes(id) || !!builtin(id)?.pinned;
}

/** The rail's current built-in entries in display order (what a new order starts from). */
function currentBuiltins(shell: UiShell): string[] {
  const { order, hidden } = shell.prefs.rail;
  const placed = order.filter((r) => !hidden.includes(r));
  for (const a of RAIL_APPS) if (a.pinned && !placed.includes(a.id) && !hidden.includes(a.id)) placed.push(a.id);
  return placed;
}

export function pinApp(shell: UiShell, id: string): Promise<boolean> {
  const order = currentBuiltins(shell);
  if (!order.includes(id)) order.push(id);
  return saveRail(shell, { order, hidden: shell.prefs.rail.hidden.filter((h) => h !== id) });
}

export function unpinApp(shell: UiShell, id: string): Promise<boolean> {
  const order = currentBuiltins(shell).filter((r) => r !== id);
  const hidden = builtin(id)?.pinned && !shell.prefs.rail.hidden.includes(id) ? [...shell.prefs.rail.hidden, id] : shell.prefs.rail.hidden;
  return saveRail(shell, { order, hidden });
}
