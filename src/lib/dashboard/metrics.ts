// The Dashboard's figures (/dashboard), read from the chat database where shared tasks, teams and
// meetings live. Projects are chat teams. Everyone sees their own work; a domain's admins also see
// their whole team: the people whose address is on their domain, the projects they are in, and
// the tasks they create or are assigned. Admins are WORKSPACE_ADMINS, each one for their own
// domain. Server-only.
import { taskHref } from "@/app/(apps)/chat/tasks-shared";
import { all } from "../chat/db";
import { listMyTasks } from "../chat/tasks";
import { isAdmin } from "../security/store";

const DAY_MS = 86_400_000;
const num = (v: unknown) => Number(v ?? 0);
const str = (v: unknown) => (typeof v === "string" ? v : "");

export const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/** Admin of their own address's domain. */
export const isDomainAdmin = (email: string) => isAdmin(email);

export type TaskCounts = { todo: number; inProgress: number; done: number; overdue: number };
export type ProjectRow = TaskCounts & { id: string; name: string; members: number; doneWeek: number };
export type PersonRow = { id: number; name: string; email: string; open: number; overdue: number; doneWeek: number; lastSeen: number | null };
export type TaskRow = { id: string; title: string; status: string; dueAt: number | null; where: string; assignees: string[]; href: string };
export type DayPoint = { day: string; created: number; done: number };
export type MeetingRow = { id: number; title: string; startsAt: number; where: string };

export type TeamMetrics = {
  domain: string;
  members: number;
  activeWeek: number;
  totals: TaskCounts & { doneWeek: number; createdWeek: number; meetingsWeek: number };
  trend: DayPoint[];
  projects: ProjectRow[];
  people: PersonRow[];
  attention: TaskRow[];
};

export type PersonalMetrics = {
  totals: { open: number; overdue: number; dueToday: number; doneWeek: number };
  tasks: TaskRow[];
  projects: ProjectRow[];
  meetings: MeetingRow[];
};

/** Local-day key (UTC) for the trend; the page labels days in the viewer's language. */
const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);

function trendOf(rows: { created: number; completed: number | null }[], now: number, days = 14): DayPoint[] {
  const points = new Map<string, DayPoint>();
  for (let i = days - 1; i >= 0; i--) {
    const k = dayKey(now - i * DAY_MS);
    points.set(k, { day: k, created: 0, done: 0 });
  }
  for (const r of rows) {
    const c = points.get(dayKey(r.created));
    if (c) c.created++;
    if (r.completed) {
      const d = points.get(dayKey(r.completed));
      if (d) d.done++;
    }
  }
  return [...points.values()];
}

const countsSql = (alias: string, now: number) => `
  SUM(${alias}.status = 'todo') AS todo,
  SUM(${alias}.status = 'in_progress') AS in_progress,
  SUM(${alias}.status = 'done') AS done,
  SUM(${alias}.status != 'done' AND ${alias}.due_at IS NOT NULL AND ${alias}.due_at < ${Math.floor(now)}) AS overdue,
  SUM(${alias}.status = 'done' AND ${alias}.completed_at > ${Math.floor(now - 7 * DAY_MS)}) AS done_week`;

const counts = (r: Record<string, unknown> | undefined): TaskCounts => ({
  todo: num(r?.todo),
  inProgress: num(r?.in_progress),
  done: num(r?.done),
  overdue: num(r?.overdue),
});

/** Projects (teams) with progress over their top-level tasks; `memberSql` picks the team members counted. */
function projectsOf(teamIds: string[], memberSql: string, memberParams: (string | number)[], now: number): ProjectRow[] {
  if (!teamIds.length) return [];
  const marks = teamIds.map(() => "?").join(",");
  const rows = all(
    `SELECT tm.id, tm.name,
       (SELECT COUNT(*) FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = tm.id AND ${memberSql}) AS members,
       ${countsSql("t", now)}
     FROM teams tm
     LEFT JOIN conversations c ON c.team_id = tm.id
     LEFT JOIN tasks t ON t.conversation_id = c.id AND t.parent_id IS NULL
     WHERE tm.id IN (${marks})
     GROUP BY tm.id
     ORDER BY tm.name COLLATE NOCASE`,
    ...memberParams,
    ...teamIds,
  );
  return rows.map((r) => ({ id: str(r.id), name: str(r.name), members: num(r.members), doneWeek: num(r.done_week), ...counts(r) }));
}

/** Names of each task's assignees and of where it lives (channel, team · channel, or group). */
function taskRows(rows: Record<string, unknown>[]): TaskRow[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => str(r.id));
  const people = new Map<string, string[]>();
  for (const a of all(
    `SELECT ta.task_id, COALESCE(NULLIF(u.name, ''), u.email) AS name FROM task_assignees ta JOIN users u ON u.id = ta.user_id
     WHERE ta.task_id IN (${ids.map(() => "?").join(",")})`,
    ...ids,
  )) {
    const k = str(a.task_id);
    people.set(k, [...(people.get(k) ?? []), str(a.name).split(" ")[0]]);
  }
  return rows.map((r) => ({
    id: str(r.id),
    title: str(r.title),
    status: str(r.status),
    dueAt: r.due_at == null ? null : num(r.due_at),
    where: [str(r.team_name), str(r.conv_name)].filter(Boolean).join(" · "),
    assignees: people.get(str(r.id)) ?? [],
    href: taskHref(str(r.conversation_id), str(r.id)),
  }));
}

export function teamMetrics(email: string, now = Date.now()): TeamMetrics {
  const domain = domainOf(email);
  const pattern = `%@${domain}`;
  const inDomain = "u.bot_id IS NULL AND lower(u.email) LIKE ?";
  const memberRows = all(`SELECT u.id, u.name, u.email, u.last_seen FROM users u WHERE ${inDomain} ORDER BY lower(COALESCE(NULLIF(u.name, ''), u.email))`, pattern);
  const ids = memberRows.map((r) => num(r.id));
  const marks = ids.map(() => "?").join(",") || "NULL";
  // The team's tasks: created by, or assigned to, someone on the domain.
  const scope = `(t.created_by IN (${marks}) OR EXISTS (SELECT 1 FROM task_assignees x WHERE x.task_id = t.id AND x.user_id IN (${marks})))`;
  const weekAgo = now - 7 * DAY_MS;

  const total = all(
    `SELECT ${countsSql("t", now)}, SUM(t.created > ${Math.floor(weekAgo)}) AS created_week FROM tasks t WHERE t.parent_id IS NULL AND ${scope}`,
    ...ids,
    ...ids,
  )[0];
  const meetingsWeek = num(
    all(`SELECT COUNT(*) AS n FROM meetings m WHERE m.created_by IN (${marks}) AND m.starts_at > ? AND m.starts_at <= ?`, ...ids, weekAgo, now)[0]?.n,
  );
  const trendRows = all(
    `SELECT t.created, t.completed_at FROM tasks t WHERE t.parent_id IS NULL AND ${scope} AND (t.created > ? OR t.completed_at > ?)`,
    ...ids,
    ...ids,
    now - 14 * DAY_MS,
    now - 14 * DAY_MS,
  ).map((r) => ({ created: num(r.created), completed: r.completed_at == null ? null : num(r.completed_at) }));

  const teamIds = all(
    `SELECT DISTINCT m.team_id FROM team_members m WHERE m.user_id IN (${marks})`,
    ...ids,
  ).map((r) => str(r.team_id));

  const people = all(
    `SELECT u.id,
       (SELECT COUNT(*) FROM task_assignees a JOIN tasks t ON t.id = a.task_id WHERE a.user_id = u.id AND t.status != 'done') AS open,
       (SELECT COUNT(*) FROM task_assignees a JOIN tasks t ON t.id = a.task_id
          WHERE a.user_id = u.id AND t.status != 'done' AND t.due_at IS NOT NULL AND t.due_at < ?) AS overdue,
       (SELECT COUNT(*) FROM tasks t WHERE t.completed_by = u.id AND t.completed_at > ?) AS done_week
     FROM users u WHERE u.id IN (${marks})`,
    now,
    weekAgo,
    ...ids,
  );
  const byId = new Map(people.map((p) => [num(p.id), p]));

  const attention = all(
    `SELECT t.id, t.title, t.status, t.due_at, t.conversation_id, c.name AS conv_name, tm.name AS team_name
     FROM tasks t JOIN conversations c ON c.id = t.conversation_id LEFT JOIN teams tm ON tm.id = c.team_id
     WHERE t.status != 'done' AND ${scope}
     ORDER BY t.due_at IS NULL, t.due_at, t.created
     LIMIT 8`,
    ...ids,
    ...ids,
  );

  return {
    domain,
    members: ids.length,
    activeWeek: memberRows.filter((r) => num(r.last_seen) > weekAgo).length,
    totals: { ...counts(total), doneWeek: num(total?.done_week), createdWeek: num(total?.created_week), meetingsWeek },
    trend: trendOf(trendRows, now),
    projects: projectsOf(teamIds, inDomain, [pattern], now),
    people: memberRows.map((r) => {
      const p = byId.get(num(r.id));
      return {
        id: num(r.id),
        name: str(r.name) || str(r.email),
        email: str(r.email),
        open: num(p?.open),
        overdue: num(p?.overdue),
        doneWeek: num(p?.done_week),
        lastSeen: r.last_seen == null ? null : num(r.last_seen),
      };
    }),
    attention: taskRows(attention),
  };
}

export function personalMetrics(userId: number, now = Date.now()): PersonalMetrics {
  const mine = listMyTasks(userId, { includeDone: true, limit: 300 });
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const open = mine.filter((t) => t.status !== "done");
  const teamIds = all("SELECT team_id FROM team_members WHERE user_id = ?", userId).map((r) => str(r.team_id));
  const meetings = all(
    `SELECT m.id, m.title, m.starts_at, c.name AS conv_name, tm.name AS team_name
     FROM meetings m
     JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
     JOIN conversations c ON c.id = m.conversation_id LEFT JOIN teams tm ON tm.id = c.team_id
     WHERE m.ended_at IS NULL AND m.starts_at >= ? AND m.starts_at <= ?
     ORDER BY m.starts_at LIMIT 6`,
    userId,
    now - 2 * 3_600_000,
    now + 7 * DAY_MS,
  );
  return {
    totals: {
      open: open.length,
      overdue: open.filter((t) => t.due && t.due.at < now).length,
      dueToday: open.filter((t) => t.due && t.due.at >= now && t.due.at <= endOfDay.getTime()).length,
      doneWeek: mine.filter((t) => t.status === "done").length,
    },
    tasks: open.slice(0, 8).map((t) => ({
      id: t.id,
      title: t.parentTitle ? `${t.parentTitle} › ${t.title}` : t.title,
      status: t.status,
      dueAt: t.due?.at ?? null,
      where: t.conversation.name,
      assignees: [],
      href: taskHref(t.conversation.id, t.id),
    })),
    projects: projectsOf(teamIds, "u.bot_id IS NULL", [], now),
    meetings: meetings.map((m) => ({
      id: num(m.id),
      title: str(m.title),
      startsAt: num(m.starts_at),
      where: [str(m.team_name), str(m.conv_name)].filter(Boolean).join(" · "),
    })),
  };
}
