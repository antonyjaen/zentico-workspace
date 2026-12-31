import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminError, adminConfigured, getDomain, listAccounts, listGroups, listMailingLists, otpOn } from "@/lib/admin/stalwart";
import { requireSession } from "@/lib/auth";
import { isAdmin } from "@/lib/security/store";
import { AccountsPanel, type AccountView } from "./AccountsPanel";
import { DomainPanel } from "./DomainPanel";
import { GroupsPanel } from "./GroupsPanel";
import { ListsPanel, type ListView } from "./ListsPanel";

export const dynamic = "force-dynamic";

const TABS = ["accounts", "groups", "lists", "domain"] as const;
type Tab = (typeof TABS)[number];

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("title") };
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const session = await requireSession();
  if (!isAdmin(session.email)) notFound();
  const t = await getTranslations("admin");
  const me = session.email.toLowerCase();
  const domain = me.slice(me.lastIndexOf("@") + 1);
  const raw = (await searchParams).tab;
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? "") ? (raw as Tab) : "accounts";

  let body: React.ReactNode;
  if (!adminConfigured()) {
    body = <Notice text={t("notConfigured")} />;
  } else {
    try {
      body = await panel(tab, domain, me);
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
        <span className="rounded-md border border-line bg-sheet-muted px-1.5 py-0.5 text-[11.5px] font-medium text-ink-mute">{domain}</span>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5 py-6">
          <nav aria-label={t("sections")} className="-mx-1 mb-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
            {TABS.map((k) => (
              <Link
                key={k}
                href={`/settings/admin?tab=${k}`}
                aria-current={k === tab ? "page" : undefined}
                className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-[13.5px] transition-colors ${
                  k === tab ? "border-primary font-medium text-ink" : "border-transparent text-ink-mute hover:text-ink"
                }`}
              >
                {t(`tabs.${k}`)}
              </Link>
            ))}
          </nav>
          {body}
          <p className="mt-10 text-[12.5px] leading-relaxed text-ink-mute">
            {t.rich("auditNote", { link: (chunks) => <Link href="/settings/security" className="underline hover:text-ink">{chunks}</Link> })}
          </p>
        </div>
      </div>
    </main>
  );
}

function Notice({ text }: { text: string }) {
  return <p className="rounded-xl border border-line bg-sheet-muted px-4 py-3 text-[13.5px] leading-relaxed text-ink-soft">{text}</p>;
}

async function panel(tab: Tab, domain: string, me: string): Promise<React.ReactNode> {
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
      return <GroupsPanel domain={domain} groups={groups} people={accounts.map((a) => ({ email: a.email.toLowerCase(), name: a.name }))} />;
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
