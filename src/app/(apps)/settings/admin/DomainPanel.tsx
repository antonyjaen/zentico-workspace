"use client";

// The domain: the DNS records the mail server needs, checked against public DNS, and where mail to
// unknown addresses goes (catch-all).
import { Check, Copy, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import type { DnsCheck, DnsStatus } from "@/lib/admin/dns";
import type { DnsRecord } from "@/lib/admin/stalwart";
import { checkDnsAction, setCatchAllAction } from "./actions";
import { Badge, ErrorText, inputClass, secondaryBtn, useAdminAction } from "./ui";

type Category = "mail" | "dkim" | "policy" | "discovery" | "dane";
const ORDER: Category[] = ["mail", "dkim", "policy", "discovery", "dane"];

function categoryOf(r: DnsRecord): Category {
  if (r.type === "TLSA") return "dane";
  if (r.name.includes("._domainkey.")) return "dkim";
  if (r.type === "MX" || r.value.startsWith("v=spf1")) return "mail";
  if (r.name.startsWith("_dmarc.") || r.name.startsWith("_mta-sts.") || r.name.startsWith("mta-sts.") || r.name.startsWith("_smtp._tls.")) return "policy";
  return "discovery";
}

const TONE: Record<DnsStatus, "on" | "off" | "warn" | "muted"> = { ok: "on", different: "off", missing: "warn", unknown: "muted" };

export function DomainPanel({ domain, records, catchAll, subAddressing, addresses }: { domain: string; records: DnsRecord[]; catchAll: string | null; subAddressing: boolean; addresses: string[] }) {
  const t = useTranslations("admin.domain");
  const [checks, setChecks] = useState<DnsCheck[] | null>(null);
  const [checking, start] = useTransition();
  const [checkError, setCheckError] = useState<string | null>(null);

  const check = useCallback(
    () =>
      start(async () => {
        const r = await checkDnsAction(domain);
        if (r.ok) {
          setChecks(r.checks);
          setCheckError(null);
        } else setCheckError(r.error);
      }),
    [],
  );
  useEffect(check, [check]);

  const rows: (DnsRecord & { status?: DnsStatus; found?: string[] })[] = checks ?? records;
  // DANE is optional (and needs DNSSEC): it never counts as a problem.
  const problems = checks?.filter((c) => categoryOf(c) !== "dane" && (c.status === "missing" || c.status === "different")).length ?? null;

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="adm-dns" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="max-w-xl">
            <h2 id="adm-dns" className="text-[15px] font-medium text-ink">
              {t("dnsTitle", { domain })}
            </h2>
            <p className="mt-0.5 text-[13px] leading-relaxed text-ink-mute">{t("dnsIntro")}</p>
          </div>
          <button type="button" className={secondaryBtn} onClick={check} disabled={checking}>
            <RefreshCw size={15} aria-hidden className={checking ? "animate-spin motion-reduce:animate-none" : ""} />
            {checking ? t("checking") : t("recheck")}
          </button>
        </div>
        {problems != null && (
          <p
            role="status"
            className={`rounded-lg border px-3 py-2 text-[13px] ${problems ? "border-amber/40 bg-amber/10 text-ink" : "border-signal/40 bg-signal/10 text-ink"}`}
          >
            {problems ? t("problems", { count: problems }) : t("allGood")}
          </p>
        )}
        <ErrorText code={checkError} />
        {ORDER.map((cat) => {
          const list = rows.filter((r) => categoryOf(r) === cat);
          if (!list.length) return null;
          return (
            <details key={cat} open={cat !== "dane"} className="group rounded-xl border border-line">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
                <span>
                  <span className="block text-[14px] text-ink">{t(`cat.${cat}`)}</span>
                  <span className="block text-[12.5px] text-ink-mute">{t(`catHint.${cat}`)}</span>
                </span>
                <CategoryBadge list={list} optional={cat === "dane"} />
              </summary>
              <div className="overflow-x-auto border-t border-line">
                <table className="w-full min-w-[560px] text-left text-[12.5px]">
                  <thead className="bg-sheet-muted text-ink-mute">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t("type")}</th>
                      <th className="px-3 py-2 font-medium">{t("host")}</th>
                      <th className="px-3 py-2 font-medium">{t("value")}</th>
                      <th className="px-3 py-2 font-medium">{t("status")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {list.map((r, i) => (
                      <tr key={`${r.type}-${r.name}-${i}`} className="align-top">
                        <td className="px-3 py-2 font-mono text-ink-soft">{r.type}</td>
                        <td className="px-3 py-2 font-mono break-all text-ink">{r.name}</td>
                        <td className="px-3 py-2">
                          <div className="flex items-start gap-1">
                            <code className="line-clamp-3 font-mono break-all text-ink-soft" title={r.value}>
                              {r.value}
                            </code>
                            <CopyButton value={r.value} />
                          </div>
                          {r.status === "different" && r.found && r.found.length > 0 && (
                            <p className="mt-1 font-mono break-all text-amber">
                              {t("found")} {r.found.join(" · ")}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2">{r.status ? <Badge tone={TONE[r.status]}>{t(`st.${r.status}`)}</Badge> : <span className="text-ink-mute">…</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          );
        })}
      </section>

      <CatchAll domain={domain} catchAll={catchAll} addresses={addresses} />

      <section aria-labelledby="adm-plus" className="rounded-xl border border-line px-4 py-3">
        <h2 id="adm-plus" className="text-[14px] text-ink">
          {t("plusTitle")}
        </h2>
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-mute">{subAddressing ? t("plusOn", { domain }) : t("plusOff")}</p>
      </section>
    </div>
  );
}

function CategoryBadge({ list, optional }: { list: { status?: DnsStatus }[]; optional: boolean }) {
  const t = useTranslations("admin.domain");
  if (list.some((r) => !r.status)) return null;
  const bad = list.filter((r) => r.status === "missing" || r.status === "different").length;
  if (bad) return <Badge tone={optional ? "muted" : "warn"}>{optional ? t("optional") : t("bad", { count: bad })}</Badge>;
  if (list.every((r) => r.status === "unknown")) return <Badge tone="muted">{t("st.unknown")}</Badge>;
  return <Badge tone="on">{t("st.ok")}</Badge>;
}

function CopyButton({ value }: { value: string }) {
  const t = useTranslations("admin.domain");
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn h-7 w-7 shrink-0"
      aria-label={t("copy")}
      title={t("copy")}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard blocked */
        }
      }}
    >
      {done ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
    </button>
  );
}

function CatchAll({ domain, catchAll, addresses }: { domain: string; catchAll: string | null; addresses: string[] }) {
  const t = useTranslations("admin.domain");
  const { pending, error, run } = useAdminAction();
  const [value, setValue] = useState(catchAll ?? "");
  const options = catchAll && !addresses.includes(catchAll) ? [catchAll, ...addresses] : addresses;
  return (
    <section aria-labelledby="adm-catchall" className="flex flex-col gap-2">
      <h2 id="adm-catchall" className="text-[15px] font-medium text-ink">
        {t("catchAllTitle")}
      </h2>
      <p className="max-w-xl text-[13px] leading-relaxed text-ink-mute">{t("catchAllIntro", { domain })}</p>
      <form
        className="flex max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => setCatchAllAction(domain, value || null));
        }}
      >
        <label htmlFor="adm-catchall-sel" className="sr-only">
          {t("catchAllTitle")}
        </label>
        <select id="adm-catchall-sel" value={value} onChange={(e) => setValue(e.target.value)} className={inputClass}>
          <option value="">{t("catchAllOff")}</option>
          {options.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <button type="submit" className={secondaryBtn} disabled={pending || value === (catchAll ?? "")}>
          {t("save")}
        </button>
      </form>
      <ErrorText code={error} />
    </section>
  );
}
