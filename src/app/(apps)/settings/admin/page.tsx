import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminError, adminConfigured, freeLocalParts, getDomain, listAccounts, listGroups, listMailingLists, otpOn } from "@/lib/admin/stalwart";
import { requireSession } from "@/lib/auth";
import { AccountsPanel, type AccountView } from "./AccountsPanel";
import { DomainPanel } from "./DomainPanel";
import { GroupsPanel } from "./GroupsPanel";
import { ListsPanel, type ListView } from "./ListsPanel";
import { AiPanel } from "./AiPanel";
import { AddDomainPanel } from "./AddDomainPanel";
import { RECOMMENDED_MAILBOXES } from "@/lib/admin/recommended";
import { adminIdentity, manageableDomains, resolveAdminDomain } from "@/lib/admin/tenant";
import { aiUsage, orgAiOf } from "@/lib/admin/store";
import { workspaceKeyAvailable } from "@/lib/mcp/hosted";

export const dynamic = "force-dynamic";

const TABS = ["accounts", "groups", "lists", "domain", "ai"] as const;
type Tab = (typeof TABS)[number];

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("title") };
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    month?: string;
    d?: string;
    add?: string;
    created?: string;
  }>;
}) {
  await requireSession();
  const id = await adminIdentity();
  if (!id) notFound();
  const t = await getTranslations("admin");
  const me = id.admin;
  const sp = await searchParams;
  // The domain ("tenant") shown: ?d= when it is one they manage, else the active account's.
  const domains = await manageableDomains(me);
  const domain = (sp.d ? await resolveAdminDomain(id, sp.d) : null) ?? (await resolveAdminDomain(id)) ?? domains[0];
  const raw = sp.tab;
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? "") ? (raw as Tab) : "accounts";

  const adding = sp.add === "1";
  let body: React.ReactNode;
  if (adding) {
    body = <AddDomainPanel />;
  } else if (tab === "ai") {
    body = await aiPanel(domain, sp.month);
  } else if (!adminConfigured()) {
    body = <Notice text={t("notConfigured")} />;
  } else {
    try {
      body = await panel(tab as Exclude<Tab, "ai">, domain, me);
    } catch (e) {
      if (!(e instanceof AdminError)) console.error("[admin] page failed:", e instanceof Error ? e.message : e);
      body = <Notice text={e instanceof AdminError && e.code === "not_found" ? t("domainMissing", { domain }) : t("loadFailed")} />;
    }
  }

  return (
    <main className="sheet flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <Link href="/mail" className="icon-btn h-9 w-9" aria-label={t("back")} title={t("back")}>
          <ArrowLeft size={17} aria-hidden />
        </Link>
        <h1 className="text-[15px] font-medium text-ink">{t("title")}</h1>
        {!adding && <span className="rounded-md border border-line bg-sheet-muted px-1.5 py-0.5 text-[11.5px] font-medium text-ink-mute">{domain}</span>}
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5 py-6">
          {!adding && (
            <nav aria-label={t("sections")} className="-mx-1 mb-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
              {TABS.map((k) => (
                <Link
                  key={k}
                  href={`/settings/admin?d=${domain}&tab=${k}`}
                  aria-current={k === tab ? "page" : undefined}
                  className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-[13.5px] transition-colors ${
                    k === tab ? "border-primary font-medium text-ink" : "border-transparent text-ink-mute hover:text-ink"
                  }`}
                >
                  {t(`tabs.${k}`)}
                </Link>
              ))}
            </nav>
          )}
          {sp.created === "1" && !adding && (
            <div role="status" className="mb-6 rounded-xl border border-signal/40 bg-signal/5 px-4 py-3 text-[13.5px] leading-relaxed text-ink">
              {t.rich("addDomain.created", {
                domain,
                link: (chunks) => (
                  <Link href={`/settings/admin?d=${domain}&tab=groups`} className="underline hover:text-ink">
                    {chunks}
                  </Link>
                ),
              })}
            </div>
          )}
          {body}
          <p className="mt-10 text-[12.5px] leading-relaxed text-ink-mute">
            {t.rich("auditNote", {
              link: (chunks) => (
                <Link href="/settings/security" className="underline hover:text-ink">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </div>
      </div>
    </main>
  );
}

function Notice({ text }: { text: string }) {
  return <p className="rounded-xl border border-line bg-sheet-muted px-4 py-3 text-[13.5px] leading-relaxed text-ink-soft">{text}</p>;
}

/** The assistant tab: works without the mail server's admin key (names are a nicety). */
async function aiPanel(domain: string, rawMonth: string | undefined): Promise<React.ReactNode> {
  const now = new Date().toISOString().slice(0, 7);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth ?? "") && rawMonth! <= now ? rawMonth! : now;
  const [y, m] = month.split("-").map(Number);
  const shift = (d: number) => new Date(Date.UTC(y, m - 1 + d, 1)).toISOString().slice(0, 7);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const rows = aiUsage(domain, `${month}-01`, last);
  let names = new Map<string, string>();
  if (adminConfigured() && rows.length) {
    try {
      names = new Map((await listAccounts(domain)).map((a) => [a.email.toLowerCase(), a.name]));
    } catch {
      /* names are optional */
    }
  }
  const org = orgAiOf(domain);
  return (
    <AiPanel
      domain={domain}
      keyHint={org.hint}
      serverKey={workspaceKeyAvailable()}
      priceIn={org.priceIn}
      priceOut={org.priceOut}
      month={month}
      prevMonth={shift(-1)}
      nextMonth={month < now ? shift(1) : null}
      usage={rows.map((r) => ({ ...r, name: names.get(r.email) || null }))}
    />
  );
}

async function panel(tab: Exclude<Tab, "ai">, domain: string, me: string): Promise<React.ReactNode> {
  switch (tab) {
    case "accounts": {
      const [accounts, groups] = await Promise.all([listAccounts(domain), listGroups(domain)]);
      const otp = await Promise.all(accounts.map((a) => otpOn(a.id).catch(() => null)));
      const groupName = new Map(groups.map((g) => [g.id, g.email]));
      const view: AccountView[] = accounts.map((a, i) => ({
        email: a.email.toLowerCase(),
        name: a.name,
        admin: a.role !== "User",
        createdAt: a.createdAt,
        usedBytes: a.usedBytes,
        quotaBytes: a.quotaBytes,
        aliases: a.aliases,
        suspended: a.suspended,
        twoFactor: otp[i],
        groups: a.groupIds.map((id) => groupName.get(id) ?? "").filter(Boolean),
      }));
      return <AccountsPanel domain={domain} me={me} accounts={view} />;
    }
    case "groups": {
      const [groups, accounts] = await Promise.all([listGroups(domain), listAccounts(domain)]);
      const recommended = await freeLocalParts(
        domain,
        RECOMMENDED_MAILBOXES.map((m) => m.local),
      ).catch(() => []);
      return (
        <GroupsPanel
          domain={domain}
          groups={groups}
          people={accounts.map((a) => ({
            email: a.email.toLowerCase(),
            name: a.name,
          }))}
          recommended={recommended}
        />
      );
    }
    case "lists": {
      let lists: ListView[] = [];
      let unavailable = false;
      try {
        lists = await listMailingLists(domain);
      } catch (e) {
        if (!(e instanceof AdminError && e.code === "no_permission")) throw e;
        unavailable = true;
      }
      return <ListsPanel domain={domain} lists={lists} unavailable={unavailable} />;
    }
    case "domain": {
      const [d, accounts, groups] = await Promise.all([getDomain(domain), listAccounts(domain), listGroups(domain)]);
      const addresses = [...accounts.map((a) => a.email), ...groups.map((g) => g.email)].map((x) => x.toLowerCase()).sort();
      return <DomainPanel domain={domain} records={d.records} catchAll={d.catchAll} subAddressing={d.subAddressing} addresses={addresses} />;
    }
  }
}
