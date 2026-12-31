"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { updateProfileAction } from "./actions";
import { SERVER_LOCALES } from "./locales";

const inputClass =
  "h-9 w-full rounded-lg border border-line-strong bg-sheet px-3 text-[14px] text-ink placeholder:text-ink-mute focus:border-ink focus:outline-none disabled:opacity-60";
const primaryBtn =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13.5px] font-medium text-primary-ink transition-colors hover:bg-primary-hover disabled:opacity-60";

const noSubscribe = () => () => {};

export function ProfileForm({
  email,
  name: initialName,
  locale: initialLocale,
  timeZone: initialTz,
  timeZones,
  editable,
}: {
  email: string;
  name: string;
  locale: string | null;
  timeZone: string | null;
  timeZones: string[];
  editable: boolean;
}) {
  const t = useTranslations("account.profile");
  const te = useTranslations("admin.errors");
  const uiLocale = useLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState(initialName);
  const [locale, setLocale] = useState(initialLocale ?? "");
  const [tz, setTz] = useState(initialTz ?? "");
  const [status, setStatus] = useState<"saved" | string | null>(null);

  const languages = useMemo(() => {
    const dn = new Intl.DisplayNames([uiLocale], { type: "language" });
    const opts: string[] = [...SERVER_LOCALES];
    if (initialLocale && !opts.includes(initialLocale)) opts.unshift(initialLocale);
    return opts.map((id) => ({ id, label: dn.of(id) ?? id }));
  }, [uiLocale, initialLocale]);

  const dirty = name !== initialName || locale !== (initialLocale ?? "") || tz !== (initialTz ?? "");
  // The device's time zone, only known in the browser (empty while server rendering).
  const browserTz = useSyncExternalStore(
    noSubscribe,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => "",
  );

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await updateProfileAction({
            name: name !== initialName ? name : undefined,
            locale: locale && locale !== (initialLocale ?? "") ? locale : undefined,
            timeZone: tz !== (initialTz ?? "") ? tz || null : undefined,
          });
          setStatus(r.ok ? "saved" : r.error);
          if (r.ok) router.refresh();
        });
      }}
    >
      <div>
        <label htmlFor="acc-name" className="text-[12.5px] font-medium text-ink-soft">
          {t("name")}
        </label>
        <input id="acc-name" value={name} onChange={(e) => setName(e.target.value)} className={`${inputClass} mt-1`} maxLength={120} disabled={!editable} />
        <p className="mt-1 text-[12px] text-ink-mute">{t("nameHint")}</p>
      </div>
      <div>
        <span className="text-[12.5px] font-medium text-ink-soft">{t("email")}</span>
        <p className="mt-1 text-[14px] text-ink">{email}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="acc-tz" className="text-[12.5px] font-medium text-ink-soft">
            {t("timeZone")}
          </label>
          <select id="acc-tz" value={tz} onChange={(e) => setTz(e.target.value)} className={`${inputClass} mt-1`} disabled={!editable}>
            <option value="">{t("timeZoneNone")}</option>
            {timeZones.map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, " ")}
              </option>
            ))}
          </select>
          {editable && browserTz && tz !== browserTz && timeZones.includes(browserTz) && (
            <button type="button" className="mt-1 text-[12px] text-ink-mute underline hover:text-ink" onClick={() => setTz(browserTz)}>
              {t("useDevice", { tz: browserTz.replace(/_/g, " ") })}
            </button>
          )}
        </div>
        <div>
          <label htmlFor="acc-locale" className="text-[12.5px] font-medium text-ink-soft">
            {t("language")}
          </label>
          <select id="acc-locale" value={locale} onChange={(e) => setLocale(e.target.value)} className={`${inputClass} mt-1`} disabled={!editable}>
            {!initialLocale && <option value="">—</option>}
            {languages.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[12px] text-ink-mute">{t("languageHint")}</p>
        </div>
      </div>
      {editable && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryBtn} disabled={pending || !dirty || !name.trim()}>
            {t("save")}
          </button>
          {status === "saved" && !dirty && (
            <span role="status" className="text-[13px] text-signal">
              {t("saved")}
            </span>
          )}
          {status && status !== "saved" && (
            <span role="alert" className="text-[13px] text-danger">
              {te.has(status) ? te(status) : te("failed")}
            </span>
          )}
        </div>
      )}
    </form>
  );
}
