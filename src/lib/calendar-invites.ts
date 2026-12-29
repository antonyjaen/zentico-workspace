// Adds meeting invitations that arrive by email to the recipient's calendar when Stalwart didn't.
//
// Stalwart processes iMIP itself (autoAddInvitations is on), but only for mail that isn't classed
// as spam and whose sender passes DMARC; a legitimate Google Calendar invite scored as spam was
// never added. The new-mail watcher (notifications/mail-watch.ts) hands every new message here;
// one with a text/calendar part is added (REQUEST) or removed (CANCEL) only when:
//   - the sender is the event's ORGANIZER and our own mail server recorded dmarc=pass (or a
//     dkim=pass) for the organizer's domain in Authentication-Results,
//   - the user is one of the ATTENDEEs, and the message isn't in the Trash,
//   - Stalwart hasn't already put an event with that UID in the calendar.
// Times keep the invitation's own zone (TZID / VTIMEZONE via lib/ics), so the calendar shows them
// correctly in any display zone. Each (user, UID) is remembered with its SEQUENCE so an invite the
// user deleted isn't recreated, while a real update (higher SEQUENCE) is applied. Server-only.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { IcsError, parseIcs } from "./ics/parse";
import { toJsCalendar } from "./ics/to-jscalendar";

type Raw = Record<string, unknown>;
export type JmapCall = (using: string[], calls: [string, Raw, string][]) => Promise<Record<string, Raw>>;

export type InviteContext = {
  email: string;
  token: string;
  jmap: JmapCall;
  mailAccountId: string;
  calendarAccountId: string;
  downloadUrl: string;
  /** Host name our mail server writes as the Authentication-Results authserv-id. */
  authServId: string;
  signal?: AbortSignal;
};

const MAIL = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
const CAL = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:calendars"];
const MAX_ICS = 512 * 1024;

/* ---------------------------------------------------------------- memory */

type SQLValue = null | number | bigint | string | Uint8Array;
type Statement = { run(...p: SQLValue[]): unknown; get(...p: SQLValue[]): Record<string, SQLValue> | undefined };
type Database = { exec(sql: string): void; prepare(sql: string): Statement };
const { DatabaseSync } = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule("node:sqlite") as {
  DatabaseSync: new (path: string, options?: { timeout?: number }) => Database;
};

function open(): Database {
  const dir = resolve(process.env.DATA_DIR?.trim() || "./data");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "calendar-invites.sqlite"), { timeout: 5000 });
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS invites (
      owner TEXT NOT NULL, uid TEXT NOT NULL, sequence INTEGER NOT NULL, event_id TEXT NOT NULL,
      cancelled INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL, PRIMARY KEY (owner, uid)
    );
    CREATE TABLE IF NOT EXISTS seen (owner TEXT NOT NULL, email_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner, email_id));`);
  return db;
}
const g = globalThis as typeof globalThis & { __zwInvitesDb?: Database };
const db = () => (g.__zwInvitesDb ??= open());

/* ------------------------------------------------------------ iCalendar */

/** Unfolded content lines of an iCalendar text. */
const unfold = (text: string) => text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");

function mailto(line: string): string {
  const i = line.toLowerCase().lastIndexOf("mailto:");
  return i < 0 ? "" : line.slice(i + 7).trim().toLowerCase();
}
function param(line: string, name: string): string {
  // Parameters sit between the property name and the ":" that starts the value.
  const valueAt = line.toLowerCase().indexOf(":mailto:");
  const head = valueAt >= 0 ? line.slice(0, valueAt) : line.slice(0, line.indexOf(":"));
  const m = new RegExp(`;${name}=("([^"]*)"|[^;]*)`, "i").exec(head);
  return m ? (m[2] ?? m[1]).trim() : "";
}

type Scheduling = { method: string; organizer: string; organizerName: string; attendees: { email: string; name: string; partstat: string; role: string }[] };

/** METHOD, ORGANIZER and ATTENDEEs of the first VEVENT (lib/ics leaves people out on purpose). */
export function schedulingOf(text: string): Scheduling {
  const lines = unfold(text);
  const method = (lines.find((l) => /^METHOD:/i.test(l)) ?? "").slice(7).trim().toUpperCase();
  const begin = lines.findIndex((l) => /^BEGIN:VEVENT/i.test(l));
  const end = lines.findIndex((l, i) => i > begin && /^END:VEVENT/i.test(l));
  const ev = begin < 0 ? [] : lines.slice(begin, end < 0 ? undefined : end);
  const org = ev.find((l) => /^ORGANIZER[;:]/i.test(l)) ?? "";
  return {
    method,
    organizer: mailto(org),
    organizerName: param(org, "CN"),
    attendees: ev
      .filter((l) => /^ATTENDEE[;:]/i.test(l))
      .map((l) => ({ email: mailto(l), name: param(l, "CN"), partstat: param(l, "PARTSTAT").toLowerCase(), role: param(l, "ROLE").toUpperCase() }))
      .filter((a) => a.email),
  };
}

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/** True when our own server authenticated the organizer's domain (DMARC pass, or DKIM pass for it). */
export function senderAuthenticated(results: string[], authServId: string, organizer: string): boolean {
  const domain = domainOf(organizer);
  return results.some((r) => {
    const [id, ...rest] = r.split(";");
    if (id.trim().toLowerCase() !== authServId.toLowerCase()) return false;
    const body = rest.join(";").toLowerCase();
    return (
      new RegExp(`dmarc=pass[^;]*header\\.from=${domain.replace(/\./g, "\\.")}\\b`).test(body) ||
      new RegExp(`dkim=pass[^;]*header\\.d=${domain.replace(/\./g, "\\.")}\\b`).test(body)
    );
  });
}

const PARTSTAT: Record<string, string> = { accepted: "accepted", declined: "declined", tentative: "tentative", delegated: "delegated" };

/** JSCalendar participants for an imported invitation (organizer + attendees, no scheduling). */
function participantsOf(s: Scheduling): Record<string, Raw> {
  const out: Record<string, Raw> = {};
  let n = 0;
  const seen = new Set<string>();
  const add = (email: string, p: Raw) => {
    if (seen.has(email)) return;
    seen.add(email);
    out[`p${++n}`] = { "@type": "Participant", email, calendarAddress: `mailto:${email}`, sendTo: { imip: `mailto:${email}` }, ...p };
  };
  const orgAsAttendee = s.attendees.find((a) => a.email === s.organizer);
  add(s.organizer, {
    ...(s.organizerName ? { name: s.organizerName } : {}),
    roles: { owner: true, attendee: true },
    participationStatus: PARTSTAT[orgAsAttendee?.partstat ?? ""] ?? "accepted",
  });
  for (const a of s.attendees) {
    add(a.email, {
      ...(a.name && a.name !== a.email ? { name: a.name } : {}),
      roles: a.role === "OPT-PARTICIPANT" ? { attendee: true, optional: true } : { attendee: true },
      participationStatus: PARTSTAT[a.partstat] ?? "needs-action",
      expectReply: true,
    });
  }
  return out;
}

/* ------------------------------------------------------------ the work */

let defaultCalendar: Map<string, string> | undefined;

async function calendarId(ctx: InviteContext): Promise<string | null> {
  defaultCalendar ??= new Map();
  const cached = defaultCalendar.get(ctx.email);
  if (cached) return cached;
  const r = await ctx.jmap(CAL, [["Calendar/get", { accountId: ctx.calendarAccountId, properties: ["id", "isDefault", "myRights"] }, "c"]]);
  const list = ((r.c?.list as Raw[] | undefined) ?? []).filter((c) => (c.myRights as Raw | undefined)?.mayWriteAll !== false);
  const id = (list.find((c) => c.isDefault === true) ?? list[0])?.id;
  if (typeof id !== "string") return null;
  defaultCalendar.set(ctx.email, id);
  return id;
}

async function existingEvent(ctx: InviteContext, uid: string): Promise<string | null> {
  const r = await ctx.jmap(CAL, [["CalendarEvent/query", { accountId: ctx.calendarAccountId, filter: { uid }, limit: 1 }, "q"]]);
  const id = (r.q?.ids as string[] | undefined)?.[0];
  return typeof id === "string" ? id : null;
}

async function download(ctx: InviteContext, blobId: string, type: string): Promise<string | null> {
  const url = ctx.downloadUrl
    .replace("{accountId}", encodeURIComponent(ctx.mailAccountId))
    .replace("{blobId}", encodeURIComponent(blobId))
    .replace("{name}", "invite.ics")
    .replace("{type}", encodeURIComponent(type || "text/calendar"));
  const res = await fetch(url, { headers: { Authorization: `Bearer ${ctx.token}` }, cache: "no-store", signal: ctx.signal });
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  return buf.byteLength > MAX_ICS ? null : new TextDecoder("utf-8").decode(buf);
}

type Outcome = "added" | "updated" | "removed" | "skipped";

/** Applies one invitation; returns what happened (for logs). */
async function apply(ctx: InviteContext, text: string, from: string, authResults: string[]): Promise<Outcome> {
  const s = schedulingOf(text);
  if (s.method !== "REQUEST" && s.method !== "CANCEL") return "skipped";
  if (!s.organizer || s.organizer !== from) return "skipped";
  if (!s.attendees.some((a) => a.email === ctx.email)) return "skipped";
  if (!senderAuthenticated(authResults, ctx.authServId, s.organizer)) return "skipped";

  let cal;
  try {
    cal = parseIcs(text);
  } catch (e) {
    if (e instanceof IcsError) return "skipped";
    throw e;
  }
  const master = cal.events.find((e) => !e.recurrenceId) ?? cal.events[0];
  if (!master) return "skipped";
  const uid = master.uid;
  const sequence = master.sequence;
  const known = db().prepare("SELECT sequence, event_id, cancelled FROM invites WHERE owner = ? AND uid = ?").get(ctx.email, uid);
  const current = await existingEvent(ctx, uid);
  const ours = !!known && !!current && String(known.event_id) === current;
  // Stalwart (or the user) already has this event and we didn't make it: leave it to them.
  if (current && !ours) return "skipped";

  if (s.method === "CANCEL") {
    if (!ours) return "skipped";
    await ctx.jmap(CAL, [["CalendarEvent/set", { accountId: ctx.calendarAccountId, destroy: [current], sendSchedulingMessages: false }, "d"]]);
    db().prepare("UPDATE invites SET cancelled = 1, sequence = ?, updated = ? WHERE owner = ? AND uid = ?").run(sequence, Date.now(), ctx.email, uid);
    return "removed";
  }

  // Seen before: only a newer version (higher SEQUENCE) is applied. Deleted by the user: stays deleted.
  if (known && sequence <= Number(known.sequence)) return "skipped";

  const item = toJsCalendar(cal).items.find((i) => i.uid === uid);
  if (!item) return "skipped";
  const event: Raw = {
    ...item.event,
    participants: participantsOf(s),
    replyTo: { imip: `mailto:${s.organizer}` },
    organizerCalendarAddress: `mailto:${s.organizer}`,
    sequence,
  };

  if (ours) {
    const { uid: _uid, ...patch } = event;
    const r = await ctx.jmap(CAL, [["CalendarEvent/set", { accountId: ctx.calendarAccountId, update: { [current]: patch }, sendSchedulingMessages: false }, "u"]]);
    if ((r.u?.notUpdated as Raw | undefined)?.[current]) throw new Error(`notUpdated ${JSON.stringify((r.u.notUpdated as Raw)[current]).slice(0, 200)}`);
    db().prepare("UPDATE invites SET sequence = ?, updated = ? WHERE owner = ? AND uid = ?").run(sequence, Date.now(), ctx.email, uid);
    return "updated";
  }

  const calId = await calendarId(ctx);
  if (!calId) return "skipped";
  const r = await ctx.jmap(CAL, [
    ["CalendarEvent/set", { accountId: ctx.calendarAccountId, create: { i: { ...event, calendarIds: { [calId]: true } } }, sendSchedulingMessages: false }, "c"],
  ]);
  const id = (r.c?.created as Record<string, Raw> | undefined)?.i?.id;
  if (typeof id !== "string") throw new Error(`notCreated ${JSON.stringify(r.c?.notCreated ?? r.c).slice(0, 300)}`);
  db()
    .prepare("INSERT INTO invites (owner, uid, sequence, event_id, cancelled, updated) VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT(owner, uid) DO UPDATE SET sequence = excluded.sequence, event_id = excluded.event_id, cancelled = 0, updated = excluded.updated")
    .run(ctx.email, uid, sequence, id, Date.now());
  return "added";
}

const isCalendarPart = (a: Raw) =>
  /^(text\/calendar|application\/(ics|x-ics))$/i.test(String(a.type ?? "")) || /\.ics$/i.test(String(a.name ?? ""));

/** Looks at new messages and adds/removes the invitations among them. Never throws. */
export async function importInvites(ctx: InviteContext, emailIds: string[], trashId?: string): Promise<void> {
  const ids = emailIds.filter((id) => !db().prepare("SELECT 1 FROM seen WHERE owner = ? AND email_id = ?").get(ctx.email, id)).slice(0, 50);
  if (!ids.length) return;
  let list: Raw[] = [];
  try {
    const r = await ctx.jmap(MAIL, [
      [
        "Email/get",
        {
          accountId: ctx.mailAccountId,
          ids,
          properties: ["from", "mailboxIds", "attachments", "header:Authentication-Results:asText:all"],
          bodyProperties: ["blobId", "type", "name", "size"],
        },
        "g",
      ],
    ]);
    list = (r.g?.list as Raw[] | undefined) ?? [];
  } catch (e) {
    console.error("[invites] Email/get:", e instanceof Error ? e.message : e);
    return;
  }
  for (const m of list) {
    const id = String(m.id ?? "");
    const remember = () => db().prepare("INSERT OR IGNORE INTO seen (owner, email_id, at) VALUES (?, ?, ?)").run(ctx.email, id, Date.now());
    const part = ((m.attachments as Raw[] | null) ?? []).find((a) => isCalendarPart(a) && typeof a.blobId === "string" && Number(a.size ?? 0) <= MAX_ICS);
    if (!part || (trashId && (m.mailboxIds as Record<string, boolean> | undefined)?.[trashId])) {
      remember();
      continue;
    }
    const from = ((m.from as { email?: string }[] | null) ?? [])[0]?.email?.toLowerCase() ?? "";
    try {
      const text = await download(ctx, String(part.blobId), String(part.type ?? ""));
      const outcome = text ? await apply(ctx, text, from, (m["header:Authentication-Results:asText:all"] as string[] | null) ?? []) : "skipped";
      if (outcome !== "skipped") console.log(`[invites] ${outcome} an invitation from ${domainOf(from)} for ${ctx.email}`);
      remember();
    } catch (e) {
      // Not remembered: the next check tries again.
      console.error("[invites] apply:", e instanceof Error ? e.message : e);
    }
  }
}

/** Mail of the last days that may hold invitations (checked once when the watcher starts). */
export async function recentInviteCandidates(ctx: InviteContext, mailboxIds: string[], days = 30): Promise<string[]> {
  const after = new Date(Date.now() - days * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
  const r = await ctx.jmap(MAIL, [
    [
      "Email/query",
      {
        accountId: ctx.mailAccountId,
        filter: { operator: "AND", conditions: [{ after, hasAttachment: true }, { operator: "OR", conditions: mailboxIds.map((inMailbox) => ({ inMailbox })) }] },
        sort: [{ property: "receivedAt", isAscending: false }],
        limit: 50,
      },
      "q",
    ],
  ]);
  return ((r.q?.ids as string[] | undefined) ?? []).filter((x): x is string => typeof x === "string");
}
