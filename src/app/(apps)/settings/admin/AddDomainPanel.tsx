"use client";

// Adds a new email domain (a new tenant) to the mail server, then opens its DNS records.
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addDomainAction } from "./actions";
import { ErrorText, inputClass, primaryBtn } from "./ui";

export function AddDomainPanel() {
  const t = useTranslations("admin.addDomain");
  const router = useRouter();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="adm-add-domain" className="flex max-w-xl flex-col gap-4">
      <div>
        <h2 id="adm-add-domain" className="text-[15px] font-medium text-ink">
          {t("title")}
        </h2>
        <p className="mt-0.5 text-[13px] leading-relaxed text-ink-mute">{t("intro")}</p>
      </div>
      <form
        className="flex flex-col gap-3 rounded-xl border border-line px-4 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await addDomainAction(name);
            if (!r.ok) return setError(r.error);
            router.push(`/settings/admin?d=${encodeURIComponent(r.domain)}&tab=domain&created=1`);
            router.refresh();
          });
        }}
      >
        <div>
          <label htmlFor="add-domain" className="text-[12.5px] font-medium text-ink-soft">
            {t("label")}
          </label>
          <input
            id="add-domain"
            value={name}
            onChange={(e) => setName(e.target.value.trim().toLowerCase())}
            placeholder="ejemplo.com"
            className={`${inputClass} mt-1`}
            spellCheck={false}
            autoComplete="off"
            maxLength={253}
            required
          />
        </div>
        <ol className="list-decimal space-y-1 pl-5 text-[12.5px] leading-relaxed text-ink-mute">
          <li>{t("step1")}</li>
          <li>{t("step2")}</li>
          <li>{t("step3")}</li>
        </ol>
        {error && ["in_use", "invalid", "no_permission"].includes(error) ? (
          <p role="alert" className="text-[13px] text-danger">
            {t(`errors.${error}`)}
          </p>
        ) : (
          <ErrorText code={error} />
        )}
        <div>
          <button type="submit" className={primaryBtn} disabled={pending || !name.includes(".")}>
            {pending ? t("adding") : t("add")}
          </button>
        </div>
      </form>
    </section>
  );
}
