// Settings → My account: replaces Stalwart's own account page. Profile (name, time zone, mail server
// language), the mailbox at a glance (storage, aliases, groups) and the way to every other account
// setting in the workspace.
import { ArrowLeft, Bell, ChevronRight, Mail, Plug, ShieldCheck } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { AdminError, adminConfigured, getOwnProfile, type OwnProfile } from "@/lib/admin/stalwart";
import { requireSession } from "@/lib/auth";
import { ProfileForm } from "./ProfileForm";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("account");
  return { title: t("title") };
}

function bytes(n: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 }).format(v)} ${units[i]}`;
}

export default async function AccountPage() {
  const session = await requireSession();
  const t = await getTranslations("account");
  const locale = await getLocale();

  let profile: OwnProfile | null = null;
  if (adminConfigured()) {
    try {
      profile = await getOwnProfile(session.email);
    } catch (e) {
      if (!(e instanceof AdminError)) console.error("[account] reading profile failed:", e instanceof Error ? e.message : e);
    }
  }
  const timeZones = Intl.supportedValuesOf("timeZone");
  const a = profile?.account;
  const pct = a?.quotaBytes ? Math.min(100, Math.round((a.usedBytes / a.quotaBytes) * 100)) : null;

  const links = [
    { href: "/settings/security", icon: ShieldCheck, title: t("links.security"), body: t("links.securityBody") },
    { href: "/mail/settings", icon: Mail, title: t("links.mail"), body: t("links.mailBody") },
    { href: "/settings/notifications", icon: Bell, title: t("links.notifications"), body: t("links.notificationsBody") },
    { href: "/settings/integrations", icon: Plug, title: t("links.integrations"), body: t("links.integrationsBody") },
  ];

  return (
    <main className="sheet flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <Link href="/mail" className="icon-btn h-9 w-9" aria-label={t("back")} title={t("back")}>
          <ArrowLeft size={17} aria-hidden />
        </Link>
        <h1 className="text-[15px] font-medium text-ink">{t("title")}</h1>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-2xl flex-col gap-8 px-5 py-6">
          <section aria-labelledby="acc-profile">
            <h2 id="acc-profile" className="text-[13px] font-medium tracking-wide text-ink-mute uppercase">
              {t("profileTitle")}
            </h2>
            <div className="mt-3 rounded-xl border border-line px-5 py-5">
              {!profile && <p className="mb-4 text-[13px] text-ink-mute">{t("readOnly")}</p>}
              <ProfileForm
                email={session.email}
                name={a?.name ?? session.name}
                locale={profile?.locale ?? null}
                timeZone={profile?.timeZone ?? null}
                timeZones={timeZones}
                editable={!!profile}
              />
            </div>
          </section>

          {a && (
            <section aria-labelledby="acc-mailbox">
              <h2 id="acc-mailbox" className="text-[13px] font-medium tracking-wide text-ink-mute uppercase">
                {t("mailboxTitle")}
              </h2>
              <dl className="mt-3 divide-y divide-line rounded-xl border border-line px-5">
                <div className="py-3">
                  <dt className="text-[12.5px] text-ink-mute">{t("storage")}</dt>
                  <dd className="mt-0.5 text-[14px] text-ink tabular-nums">
                    {a.quotaBytes ? t("storageOf", { used: bytes(a.usedBytes, locale), total: bytes(a.quotaBytes, locale) }) : bytes(a.usedBytes, locale)}
                    {pct != null && (
                      <span className="mt-1.5 block h-1.5 max-w-xs overflow-hidden rounded-full bg-line" aria-hidden>
                        <span className={`block h-full rounded-full ${pct >= 90 ? "bg-danger" : "bg-primary"}`} style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </dd>
                </div>
                <div className="py-3">
                  <dt className="text-[12.5px] text-ink-mute">{t("aliases")}</dt>
                  <dd className="mt-0.5 text-[14px] break-all text-ink">{a.aliases.length ? a.aliases.join(", ") : t("none")}</dd>
                </div>
                {profile && profile.groups.length > 0 && (
                  <div className="py-3">
                    <dt className="text-[12.5px] text-ink-mute">{t("groups")}</dt>
                    <dd className="mt-0.5 text-[14px] break-all text-ink">{profile.groups.join(", ")}</dd>
                  </div>
                )}
              </dl>
              <p className="mt-2 text-[12px] text-ink-mute">{t("mailboxHint")}</p>
            </section>
          )}

          <section aria-labelledby="acc-more">
            <h2 id="acc-more" className="text-[13px] font-medium tracking-wide text-ink-mute uppercase">
              {t("moreTitle")}
            </h2>
            <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
              {links.map(({ href, icon: Icon, title, body }) => (
                <li key={href}>
                  <Link href={href} className="flex items-center gap-3 px-5 py-3.5 hover:bg-hover">
                    <Icon size={18} aria-hidden className="shrink-0 text-ink-mute" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] text-ink">{title}</span>
                      <span className="block text-[12.5px] text-ink-mute">{body}</span>
                    </span>
                    <ChevronRight size={16} aria-hidden className="shrink-0 text-ink-mute" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </main>
  );
}
