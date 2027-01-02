"use client";

// Settings → Administration → Assistant: the organization's MiniMax key for the built-in assistant
// and how many tokens each person used (with an estimated cost at the admin's prices).
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { removeOrgAiKeyAction, setOrgAiKeyAction, setOrgAiPricesAction } from "./actions";
import { Badge, ErrorText, inputClass, primaryBtn, secondaryBtn, dangerBtn, useAdminAction } from "./ui";

export type AiUsageView = { email: string; name: string | null; source: "own" | "org"; requests: number; input: number; output: number; lastDay: string };

export function AiPanel({
  domain,
  keyHint,
  serverKey,
  priceIn,
  priceOut,
  month,
  prevMonth,
  nextMonth,
  usage,
}: {
  domain: string;
  /** Last characters of the organization's key, or null when it has none. */
  keyHint: string | null;
  /** The server has a MINIMAX_API_KEY used when the organization has no key of its own. */
  serverKey: boolean;
  priceIn: number;
  priceOut: number;
  /** YYYY-MM shown. */
  month: string;
  prevMonth: string;
  nextMonth: string | null;
  usage: AiUsageView[];
}) {
  const t = useTranslations("admin.ai");
  const locale = useLocale();
  const key = useAdminAction();
  const prices = useAdminAction();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState(String(priceIn));
  const [pout, setPout] = useState(String(priceOut));
  const [confirmRemove, setConfirmRemove] = useState(false);

  const num = new Intl.NumberFormat(locale);
  const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const cost = (u: { input: number; output: number }) => (u.input * priceIn + u.output * priceOut) / 1_000_000;
  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

  const org = usage.filter((u) => u.source === "org");
  const own = usage.filter((u) => u.source === "own");
  const sum = (rows: AiUsageView[]) => rows.reduce((a, u) => ({ requests: a.requests + u.requests, input: a.input + u.input, output: a.output + u.output }), { requests: 0, input: 0, output: 0 });
  const orgTotal = sum(org);
  const pricesDirty = pin !== String(priceIn) || pout !== String(priceOut);
  const priceValid = [pin, pout].every((v) => v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0);

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="ai-key">
        <h2 id="ai-key" className="text-[15px] font-medium text-ink">
          {t("keyTitle")}
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-mute">{t("keyIntro")}</p>
        <div className="mt-3 flex flex-col gap-3 rounded-xl border border-line px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {keyHint ? (
              <>
                <Badge tone="on">{t("keyOn")}</Badge>
                <code className="font-mono text-[13px] text-ink-soft">••••{keyHint}</code>
              </>
            ) : serverKey ? (
              <Badge tone="muted">{t("keyServer")}</Badge>
            ) : (
              <Badge tone="off">{t("keyNone")}</Badge>
            )}
          </div>
          <p className="text-[12.5px] leading-relaxed text-ink-mute">{keyHint ? t("keyOnHint") : serverKey ? t("keyServerHint") : t("keyNoneHint")}</p>

          {editing || !keyHint ? (
            <form
              className="flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                key.run(
                  () => setOrgAiKeyAction(domain, draft),
                  () => {
                    setDraft("");
                    setEditing(false);
                  },
                );
              }}
            >
              <label htmlFor="ai-key-input" className="sr-only">
                {t("keyLabel")}
              </label>
              <input
                id="ai-key-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t("keyPlaceholder")}
                className={`${inputClass} font-mono`}
              />
              <div className="flex shrink-0 gap-2">
                <button type="submit" className={primaryBtn} disabled={key.pending || draft.trim().length < 20}>
                  {key.pending ? t("checking") : t("keySave")}
                </button>
                {editing && (
                  <button type="button" className={secondaryBtn} onClick={() => setEditing(false)}>
                    {t("cancel")}
                  </button>
                )}
              </div>
            </form>
          ) : confirmRemove ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2">
              <p className="flex-1 text-[13px] text-ink">{serverKey ? t("removeBodyServer") : t("removeBody")}</p>
              <button type="button" className={dangerBtn} disabled={key.pending} onClick={() => key.run(() => removeOrgAiKeyAction(domain), () => setConfirmRemove(false))}>
                {t("remove")}
              </button>
              <button type="button" className={secondaryBtn} onClick={() => setConfirmRemove(false)}>
                {t("cancel")}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryBtn} onClick={() => setEditing(true)}>
                {t("replace")}
              </button>
              <button type="button" className={dangerBtn} onClick={() => setConfirmRemove(true)}>
                {t("remove")}
              </button>
            </div>
          )}
          <ErrorText code={key.error} />
        </div>
      </section>

      <section aria-labelledby="ai-usage">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="ai-usage" className="text-[15px] font-medium text-ink">
            {t("usageTitle")}
          </h2>
          <div className="flex items-center gap-1">
            <Link href={`/settings/admin?d=${domain}&tab=ai&month=${prevMonth}`} className="icon-btn h-8 w-8" aria-label={t("prevMonth")} title={t("prevMonth")}>
              <ChevronLeft size={16} aria-hidden />
            </Link>
            <span className="min-w-[9rem] text-center text-[13.5px] text-ink first-letter:uppercase">{monthLabel}</span>
            {nextMonth ? (
              <Link href={`/settings/admin?d=${domain}&tab=ai&month=${nextMonth}`} className="icon-btn h-8 w-8" aria-label={t("nextMonth")} title={t("nextMonth")}>
                <ChevronRight size={16} aria-hidden />
              </Link>
            ) : (
              <span className="h-8 w-8" aria-hidden />
            )}
          </div>
        </div>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-mute">{t("usageIntro")}</p>

        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            [t("totalCost"), usd.format(cost(orgTotal))],
            [t("requests"), num.format(orgTotal.requests)],
            [t("input"), num.format(orgTotal.input)],
            [t("output"), num.format(orgTotal.output)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-line px-3 py-2.5">
              <dt className="text-[12px] text-ink-mute">{k}</dt>
              <dd className="mt-0.5 text-[16px] font-medium text-ink tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>

        {usage.length === 0 ? (
          <p className="mt-3 rounded-xl border border-line bg-sheet-muted px-4 py-3 text-[13.5px] text-ink-soft">{t("empty")}</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-[12px] text-ink-mute">
                  <th className="px-3 py-2 font-medium">{t("person")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("requests")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("input")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("output")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("cost")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {[...org, ...own].map((u) => (
                  <tr key={`${u.email}:${u.source}`}>
                    <td className="px-3 py-2">
                      <span className="block text-ink">{u.name || u.email}</span>
                      <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-mute">
                        {u.name && <span>{u.email}</span>}
                        {u.source === "own" && <Badge tone="muted">{t("ownKey")}</Badge>}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right text-ink tabular-nums">{num.format(u.requests)}</td>
                    <td className="px-3 py-2 text-right text-ink tabular-nums">{num.format(u.input)}</td>
                    <td className="px-3 py-2 text-right text-ink tabular-nums">{num.format(u.output)}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${u.source === "own" ? "text-ink-mute" : "text-ink"}`}>{usd.format(cost(u))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {own.length > 0 && <p className="mt-2 text-[12px] text-ink-mute">{t("ownKeyHint")}</p>}
      </section>

      <section aria-labelledby="ai-prices">
        <h2 id="ai-prices" className="text-[15px] font-medium text-ink">
          {t("pricesTitle")}
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-mute">{t("pricesIntro")}</p>
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            prices.run(() => setOrgAiPricesAction(domain, { priceIn: Number(pin), priceOut: Number(pout) }));
          }}
        >
          <div>
            <label htmlFor="ai-price-in" className="text-[12.5px] font-medium text-ink-soft">
              {t("priceIn")}
            </label>
            <input id="ai-price-in" inputMode="decimal" value={pin} onChange={(e) => setPin(e.target.value)} className={`${inputClass} mt-1 w-36 tabular-nums`} />
          </div>
          <div>
            <label htmlFor="ai-price-out" className="text-[12.5px] font-medium text-ink-soft">
              {t("priceOut")}
            </label>
            <input id="ai-price-out" inputMode="decimal" value={pout} onChange={(e) => setPout(e.target.value)} className={`${inputClass} mt-1 w-36 tabular-nums`} />
          </div>
          <button type="submit" className={secondaryBtn} disabled={prices.pending || !pricesDirty || !priceValid}>
            {t("pricesSave")}
          </button>
        </form>
        <div className="mt-2">
          <ErrorText code={prices.error} />
        </div>
      </section>
    </div>
  );
}
