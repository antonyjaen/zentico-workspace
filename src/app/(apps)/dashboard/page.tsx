// /dashboard: metrics of the person's own work (tasks, projects, meetings) and, for a domain's
// admins, of their whole team (?view=team, their default). Data: lib/dashboard/metrics.ts.
import { AlertTriangle, CheckCircle2, CircleDot, ListTodo, Users } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { chatUser } from "@/lib/chat/session";
import { domainOf, isDomainAdmin, personalMetrics, teamMetrics, type DayPoint, type ProjectRow, type TaskRow } from "@/lib/dashboard/metrics";
import { Ago, When } from "./When";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("panel");
  return { title: t("title") };
}

type T = Awaited<ReturnType<typeof getTranslations<"panel">>>;

const CARD = "rounded-xl border border-line bg-sheet";

function Kpi({ label, value, hint, icon, tone }: { label: string; value: number; hint?: string; icon: ReactNode; tone?: "danger" | "primary" }) {
  return (
    <div className={`${CARD} flex flex-col gap-3 p-4`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-ink-soft">{label}</span>
        <span
          className={`grid h-8 w-8 place-items-center rounded-lg ${tone === "danger" && value > 0 ? "bg-[color-mix(in_oklab,var(--color-danger)_14%,transparent)] text-danger" : "bg-primary-soft text-primary-soft-ink"}`}
        >
          {icon}
        </span>
      </div>
      <span className={`text-[30px] leading-none font-semibold tabular-nums ${tone === "danger" && value > 0 ? "text-danger" : "text-ink"}`}>{value}</span>
      {hint && <span className="text-[12px] text-ink-mute">{hint}</span>}
    </div>
  );
}

function Section({ title, hint, children, className = "" }: { title: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`${CARD} flex min-w-0 flex-col gap-4 p-5 ${className}`}>
      <header>
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {hint && <p className="mt-0.5 text-[12px] text-ink-mute">{hint}</p>}
      </header>
      {children}
    </section>
  );
}

function Trend({ points, t }: { points: DayPoint[]; t: T }) {
  const max = Math.max(1, ...points.map((p) => Math.max(p.created, p.done)));
  if (points.every((p) => !p.created && !p.done)) return <p className="grid h-40 place-items-center text-[13px] text-ink-mute">{t("trendEmpty")}</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex h-40 items-end gap-1.5" role="img" aria-label={t("trendHint")}>
        {points.map((p) => (
          <div key={p.day} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
            <div className="flex h-full w-full items-end justify-center gap-0.5">
              <span className="w-1/2 max-w-3 rounded-t-sm bg-line-strong" style={{ height: `${(p.created / max) * 100}%` }} title={`${t("trendCreated")}: ${p.created}`} />
              <span className="w-1/2 max-w-3 rounded-t-sm bg-primary" style={{ height: `${(p.done / max) * 100}%` }} title={`${t("trendDone")}: ${p.done}`} />
            </div>
            <span className="text-[10.5px] text-ink-mute">
              <When at={Date.parse(`${p.day}T12:00:00Z`)} format="day" utcDay />
            </span>
          </div>
        ))}
      </div>
      <div className="flex gap-4 text-[12px] text-ink-soft">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-line-strong" />
          {t("trendCreated")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-primary" />
          {t("trendDone")}
        </span>
      </div>
    </div>
  );
}

function Projects({ rows, t }: { rows: ProjectRow[]; t: T }) {
  if (!rows.length) return <p className="text-[13px] text-ink-mute">{t("noProjects")}</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {rows.map((p) => {
        const total = p.todo + p.inProgress + p.done;
        const pct = total ? Math.round((p.done / total) * 100) : 0;
        return (
          <li key={p.id} className="flex flex-col gap-2.5 rounded-lg border border-line p-3.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[14px] font-medium text-ink">{p.name}</span>
              <span className="shrink-0 text-[12px] text-ink-mute">{t("projectMembers", { count: p.members })}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-sheet-muted">
              <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-soft">
              <span>{total ? t("projectProgress", { done: p.done, total }) : t("noTasks")}</span>
              {p.inProgress > 0 && <span>{`${p.inProgress} ${t("status.in_progress").toLowerCase()}`}</span>}
              {p.overdue > 0 && <span className="font-medium text-danger">{`${p.overdue} ${t("overdueTag").toLowerCase()}`}</span>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Tasks({ rows, empty, t, now }: { rows: TaskRow[]; empty: string; t: T; now: number }) {
  if (!rows.length) return <p className="text-[13px] text-ink-mute">{empty}</p>;
  return (
    <ul className="-my-1 divide-y divide-line">
      {rows.map((task) => {
        const overdue = task.dueAt !== null && task.dueAt < now;
        return (
          <li key={task.id}>
            <Link href={task.href} className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-hover" title={t("openChat")}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${task.status === "in_progress" ? "bg-[var(--color-amber)]" : "bg-line-strong"}`} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13.5px] text-ink">{task.title}</span>
                <span className="truncate text-[12px] text-ink-mute">{[task.where, task.assignees.join(", ")].filter(Boolean).join(" · ")}</span>
              </span>
              <span className={`shrink-0 text-[12px] tabular-nums ${overdue ? "font-medium text-danger" : "text-ink-soft"}`}>
                {task.dueAt === null ? t("noDue") : <When at={task.dueAt} />}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const user = await chatUser();
  const t = await getTranslations("panel");
  const admin = isDomainAdmin(user.email);
  const view = admin && (await searchParams).view !== "me" ? "team" : "me";
  const now = Date.now();
  const first = (user.name || user.email).split(/[ @]/)[0];

  const toggle = admin && (
    <nav className="inline-flex rounded-lg border border-line bg-sheet p-0.5 text-[13px]" aria-label={t("title")}>
      {(["team", "me"] as const).map((v) => (
        <Link
          key={v}
          href={v === "team" ? "/dashboard" : "/dashboard?view=me"}
          aria-current={view === v ? "page" : undefined}
          className={`rounded-md px-3 py-1.5 font-medium ${view === v ? "bg-primary-soft text-primary-soft-ink" : "text-ink-soft hover:text-ink"}`}
        >
          {v === "team" ? t("viewTeam") : t("viewMe")}
        </Link>
      ))}
    </nav>
  );

  let body: ReactNode;
  let subtitle: string;
  if (view === "team") {
    const m = teamMetrics(user.email, now);
    subtitle = t("teamSubtitle", { members: m.members, domain: m.domain, active: m.activeWeek });
    body = (
      <>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label={t("kpi.open")} value={m.totals.todo + m.totals.inProgress} hint={t("kpi.createdWeek", { count: m.totals.createdWeek })} icon={<ListTodo size={16} />} />
          <Kpi label={t("kpi.inProgress")} value={m.totals.inProgress} hint={t("kpi.meetingsWeek", { count: m.totals.meetingsWeek })} icon={<CircleDot size={16} />} />
          <Kpi label={t("kpi.overdue")} value={m.totals.overdue} hint={m.totals.overdue ? t("kpi.needsAttention") : t("kpi.noneOverdue")} icon={<AlertTriangle size={16} />} tone="danger" />
          <Kpi label={t("kpi.doneWeek")} value={m.totals.doneWeek} icon={<CheckCircle2 size={16} />} />
        </div>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <Section title={t("trendTitle")} hint={t("trendHint")}>
            <Trend points={m.trend} t={t} />
          </Section>
          <Section title={t("attentionTitle")}>
            <Tasks rows={m.attention} empty={t("attentionEmpty")} t={t} now={now} />
          </Section>
        </div>
        <Section title={t("projectsTitle")} hint={t("projectsHint")}>
          <Projects rows={m.projects} t={t} />
        </Section>
        <Section title={t("peopleTitle")}>
          <div className="-mx-5 overflow-x-auto px-5">
            <table className="w-full min-w-[34rem] text-left text-[13px]">
              <thead className="text-[12px] text-ink-mute">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-medium">{t("colPerson")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("colOpen")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("colOverdue")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("colDoneWeek")}</th>
                  <th className="py-2 pl-3 text-right font-medium">{t("colLastSeen")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {m.people.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 pr-3">
                      <span className="block truncate text-ink">{p.name}</span>
                      <span className="block truncate text-[12px] text-ink-mute">{p.email}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-ink">{p.open}</td>
                    <td className={`px-3 py-2.5 text-right tabular-nums ${p.overdue ? "font-medium text-danger" : "text-ink-soft"}`}>{p.overdue}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-ink">{p.doneWeek}</td>
                    <td className="py-2.5 pl-3 text-right text-ink-soft">{p.lastSeen ? <Ago at={p.lastSeen} /> : t("never")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </>
    );
  } else {
    const m = personalMetrics(user.id, now);
    subtitle = t("meSubtitle");
    body = (
      <>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label={t("kpi.open")} value={m.totals.open} icon={<ListTodo size={16} />} />
          <Kpi label={t("kpi.dueToday")} value={m.totals.dueToday} icon={<CircleDot size={16} />} />
          <Kpi label={t("kpi.overdue")} value={m.totals.overdue} hint={m.totals.overdue ? t("kpi.needsAttention") : t("kpi.noneOverdue")} icon={<AlertTriangle size={16} />} tone="danger" />
          <Kpi label={t("kpi.doneWeek")} value={m.totals.doneWeek} icon={<CheckCircle2 size={16} />} />
        </div>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <Section title={t("myTasksTitle")}>
            <Tasks rows={m.tasks} empty={t("myTasksEmpty")} t={t} now={now} />
          </Section>
          <Section title={t("meetingsTitle")}>
            {m.meetings.length ? (
              <ul className="-my-1 divide-y divide-line">
                {m.meetings.map((x) => (
                  <li key={x.id} className="flex items-center gap-3 py-2.5">
                    <span className="w-28 shrink-0 text-[12px] font-medium text-ink tabular-nums">
                      <When at={x.startsAt} format="datetime" />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-[13.5px] text-ink">{x.title || x.where}</span>
                      {x.title && x.where && <span className="truncate text-[12px] text-ink-mute">{x.where}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-ink-mute">{t("meetingsEmpty")}</p>
            )}
          </Section>
        </div>
        <Section title={t("projectsTitle")} hint={t("projectsHint")}>
          <Projects rows={m.projects} t={t} />
        </Section>
      </>
    );
  }

  return (
    <main className="sheet flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-8">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[24px] font-semibold tracking-tight text-ink">{t("greeting", { name: first })}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-[13.5px] text-ink-soft">
              {subtitle}
              {admin && (
                <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-[11.5px] font-medium text-primary-soft-ink">
                  <Users size={12} aria-hidden />
                  {t("adminOf", { domain: domainOf(user.email) })}
                </span>
              )}
            </p>
          </div>
          {toggle}
        </header>
        {body}
      </div>
    </main>
  );
}
