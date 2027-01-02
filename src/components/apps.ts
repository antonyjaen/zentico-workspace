import { CalendarDays, ChartColumn, FolderClosed, LayoutGrid, Mail, MessageSquare, Sparkles, Users, Video, type LucideIcon } from "lucide-react";

export type AppId = "assistant" | "mail" | "dashboard" | "widgets" | "chat" | "calendar" | "contacts" | "drive" | "meet";

/**
 * `rail: false` hides an app from the app rail and launcher while keeping its routes (Contacts
 * now lives inside Chat → People; /contacts stays for advanced address-book management). Docs is
 * not an app of its own: documents live in Drive (Documents section), editors under /docs/*.
 */
/**
 * `pinned`: in the rail by default (the rest open from the apps menu, top right). People pin or
 * unpin apps from that menu and drag to reorder the rail (ui.json shell.rail order / hidden).
 */
export const APPS: { id: AppId; href: string; icon: LucideIcon; color: string; ready: boolean; pinned: boolean; rail?: boolean; match?: string[] }[] = [
  // A chat with the user's agent over the whole workspace, answering with generative UI.
  { id: "assistant", href: "/assistant", icon: Sparkles, color: "var(--color-accent)", ready: true, pinned: true },
  { id: "mail", href: "/mail", icon: Mail, color: "var(--color-app-mail)", ready: true, pinned: true },
  { id: "chat", href: "/chat", icon: MessageSquare, color: "var(--color-app-chat)", ready: true, pinned: true },
  // Widgets + a chat with the user's own Claude, who can customize it (the UI pages, /widgets/*).
  { id: "widgets", href: "/widgets", icon: LayoutGrid, color: "var(--color-accent)", ready: true, pinned: true },
  { id: "calendar", href: "/calendar", icon: CalendarDays, color: "var(--color-app-calendar)", ready: true, pinned: false },
  // The document editors (/docs/*) are part of Drive.
  { id: "drive", href: "/drive", icon: FolderClosed, color: "var(--color-app-drive)", ready: true, pinned: false, match: ["/docs"] },
  { id: "meet", href: "/meet", icon: Video, color: "var(--color-app-meet)", ready: true, pinned: false },
  // Metrics of the person's work, and for a domain's admins, of their whole team.
  { id: "dashboard", href: "/dashboard", icon: ChartColumn, color: "var(--color-accent)", ready: true, pinned: false },
  { id: "contacts", href: "/contacts", icon: Users, color: "var(--color-app-contacts)", ready: true, pinned: false, rail: false },
];

/** Apps shown in the rail and the launcher. */
export const RAIL_APPS = APPS.filter((a) => a.rail !== false);

export const UPCOMING_APPS = APPS.filter((a) => !a.ready).map((a) => a.id);
