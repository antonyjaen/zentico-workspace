"use client";

// Admins: the organization's rules for what the agent may do as a domain admin (each action either
// waits for the admin's Approve in the chat or runs directly) and the audit log of those actions.
import { ShieldCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setAdminRuleAction } from "./actions";

export type AdminAgentView = {
  domain: string;
  configured: boolean;
  rules: Record<string, "ask" | "auto">;
  audit: { id: number; at: number; actor: string; action: string; target: string; detail: string | null; ok: boolean }[];
};

const ACTIONS = ["account_create", "password_reset", "twofa_reset", "mail_read"] as const;

export function AdminAgentCard({ view }: { view: AdminAgentView }) {
  const t = useTranslations("security.agentAdmin");
  const locale = useLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState(false);
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

  const change = (action: string, mode: string) =>
    start(async () => {
      const r = await setAdminRuleAction(action, mode);
      setError(!r.ok);
      if (r.ok) router.refresh();
    });

  return (
    <section aria-labelledby="sec-agent-admin" className="mt-8">
      <div className="flex items-center gap-2">
        <h2 id="sec-agent-admin" className="text-[13px] font-medium tracking-wide text-ink-mute uppercase">
          {t("title")}
        </h2>
        <span className="rounded-md border border-line bg-sheet-muted px-1.5 py-0.5 text-[11.5px] font-medium text-ink-mute">{view.domain}</span>
      </div>
      <div className="mt-3 rounded-xl border border-line px-5 py-4">
        <p className="flex gap-2 text-[13.5px] leading-relaxed text-ink-soft">
          <ShieldCheck size={16} aria-hidden className="mt-0.5 shrink-0 text-ink-mute" />
          {view.configured ? t("intro", { domain: view.domain }) : t("notConfigured")}
        </p>
        <ul className="mt-4 divide-y divide-line">
          {ACTIONS.map((a) => (
            <li key={a} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-[14px] text-ink">{t(`actions.${a}`)}</p>
                <p className="text-[12.5px] text-ink-mute">{t(`hints.${a}`)}</p>
              </div>
              <select
                id={`rule-${a}`}
                value={view.rules[a] ?? "ask"}
                disabled={pending}
                onChange={(e) => change(a, e.target.value)}
                aria-label={t(`actions.${a}`)}
                className="h-9 rounded-lg border border-line-strong bg-sheet px-2.5 text-[13.5px] text-ink"
              >
                <option value="ask">{t("ask")}</option>
                <option value="auto">{t("auto")}</option>
              </select>
            </li>
          ))}
        </ul>
        {error && (
          <p role="alert" className="mt-2 text-[13px] text-danger">
            {t("saveFailed")}
          </p>
        )}
      </div>

      <h3 className="mt-6 text-[13px] font-medium text-ink">{t("auditTitle")}</h3>
      {view.audit.length === 0 ? (
        <p className="mt-2 text-[13px] text-ink-mute">{t("auditEmpty")}</p>
      ) : (
        <div className="mt-2 overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-left text-[12.5px]">
            <thead className="bg-sheet-muted text-ink-mute">
              <tr>
                <th className="px-3 py-2 font-medium">{t("when")}</th>
                <th className="px-3 py-2 font-medium">{t("who")}</th>
                <th className="px-3 py-2 font-medium">{t("what")}</th>
                <th className="px-3 py-2 font-medium">{t("target")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {view.audit.map((e) => (
                <tr key={e.id} className="align-top">
                  <td className="px-3 py-2 whitespace-nowrap text-ink-mute tabular-nums">{fmt.format(e.at)}</td>
                  <td className="px-3 py-2 text-ink-soft">{e.actor}</td>
                  <td className="px-3 py-2 text-ink">
                    {t.has(`log.${e.action}`) ? t(`log.${e.action}`) : e.action}
                    {!e.ok && <span className="ml-1.5 text-danger">· {e.detail === "not_approved" ? t("notApproved") : t("failed")}</span>}
                    {e.detail && e.detail !== "not_approved" && <span className="block text-ink-mute">{e.detail}</span>}
                  </td>
                  <td className="px-3 py-2 break-all text-ink-soft">{e.target}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
