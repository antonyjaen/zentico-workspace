"use client";

import { ChevronDown, Plus, Search } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import {
  createAccountAction,
  deleteAccountAction,
  renameAccountAction,
  resetPasswordAction,
  resetTwoFactorAction,
  setAliasesAction,
  setQuotaAction,
  setSuspendedAction,
} from "./actions";
import { AddressList, Badge, ConfirmDelete, ErrorText, formatBytes, inputClass, PasswordOnce, primaryBtn, secondaryBtn, dangerBtn, useAdminAction } from "./ui";

export type AccountView = {
  email: string;
  name: string;
  admin: boolean;
  createdAt: string | null;
  usedBytes: number;
  quotaBytes: number | null;
  aliases: string[];
  suspended: boolean;
  twoFactor: boolean | null;
  groups: string[];
};

const GB = 1024 ** 3;

/** Addresses most organizations want, suggested while missing (postmaster@ and abuse@ are expected by other mail servers). */
const RECOMMENDED = ["info", "soporte", "ventas", "facturas", "postmaster", "abuse"] as const;

export function AccountsPanel({ domain, me, accounts }: { domain: string; me: string; accounts: AccountView[] }) {
  const t = useTranslations("admin.accounts");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ email: string; password: string } | null>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? accounts.filter((a) => a.email.includes(q) || a.name.toLowerCase().includes(q) || a.aliases.some((x) => x.includes(q))) : accounts;
  }, [accounts, query]);
  const without2fa = accounts.filter((a) => a.twoFactor === false && !a.suspended).length;
  const suspended = accounts.filter((a) => a.suspended).length;

  return (
    <section aria-labelledby="adm-accounts" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="adm-accounts" className="text-[15px] font-medium text-ink">
            {t("title")}
          </h2>
          <p className="mt-0.5 text-[13px] text-ink-mute">
            {t("summary", { count: accounts.length, without2fa, suspended })}
          </p>
        </div>
        {!creating && (
          <button type="button" className={primaryBtn} onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden />
            {t("new")}
          </button>
        )}
      </div>

      {revealed && <PasswordOnce email={revealed.email} password={revealed.password} onClose={() => setRevealed(null)} />}
      {creating && (
        <NewAccount
          domain={domain}
          onCancel={() => setCreating(false)}
          onCreated={(r) => {
            setCreating(false);
            setRevealed(r);
          }}
        />
      )}

      <Recommended domain={domain} accounts={accounts} onCreated={setRevealed} />

      <div className="relative">
        <Search size={15} aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-mute" />
        <label htmlFor="adm-search" className="sr-only">
          {t("search")}
        </label>
        <input id="adm-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} className={`${inputClass} pl-9`} />
      </div>

      {shown.length === 0 ? (
        <p className="py-6 text-center text-[13.5px] text-ink-mute">{t("none")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {shown.map((a) => (
            <AccountRow
              key={a.email}
              a={a}
              domain={domain}
              isMe={a.email === me}
              open={open === a.email}
              onToggle={() => setOpen(open === a.email ? null : a.email)}
              onPassword={setRevealed}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Suggested accounts still missing in the domain, created with one click (temporary password shown once). */
function Recommended({ domain, accounts, onCreated }: { domain: string; accounts: AccountView[]; onCreated: (r: { email: string; password: string }) => void }) {
  const t = useTranslations("admin.recommended");
  const { pending, error, run } = useAdminAction();
  const taken = new Set(accounts.flatMap((a) => [a.email, ...a.aliases]));
  const missing = RECOMMENDED.filter((l) => !taken.has(`${l}@${domain}`));
  if (!missing.length) return null;
  return (
    <div className="rounded-xl border border-line bg-sheet-muted px-4 py-3">
      <h3 className="text-[13.5px] font-medium text-ink">{t("title")}</h3>
      <p className="mt-0.5 max-w-xl text-[12.5px] leading-relaxed text-ink-mute">{t("intro")}</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {missing.map((l) => (
          <li key={l}>
            <button
              type="button"
              disabled={pending}
              title={t(`why.${l}`)}
              onClick={() => run(() => createAccountAction(domain, l, t(`names.${l}`)), (r) => onCreated({ email: r.email, password: r.password }))}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-sheet px-2.5 text-[13px] text-ink transition-colors hover:bg-hover disabled:opacity-60"
            >
              <Plus size={14} aria-hidden className="text-ink-mute" />
              {l}@{domain}
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-1">
        <ErrorText code={error} />
      </div>
    </div>
  );
}

function NewAccount({ domain, onCancel, onCreated }: { domain: string; onCancel: () => void; onCreated: (r: { email: string; password: string }) => void }) {
  const t = useTranslations("admin.accounts");
  const [name, setName] = useState("");
  const [local, setLocal] = useState("");
  const [touched, setTouched] = useState(false);
  const { pending, error, run } = useAdminAction();
  // Suggest the address from the name ("María López" → "maria.lopez") until it is edited by hand.
  const suggested = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
  const address = touched ? local : suggested;

  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createAccountAction(domain, address, name), (r) => onCreated({ email: r.email, password: r.password }));
      }}
    >
      <p className="text-[14px] font-medium text-ink">{t("new")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="new-name" className="text-[12.5px] font-medium text-ink-soft">
            {t("name")}
          </label>
          <input id="new-name" value={name} onChange={(e) => setName(e.target.value)} className={`${inputClass} mt-1`} required maxLength={120} autoComplete="off" />
        </div>
        <div>
          <label htmlFor="new-local" className="text-[12.5px] font-medium text-ink-soft">
            {t("address")}
          </label>
          <div className="mt-1 flex items-center rounded-lg border border-line-strong focus-within:border-ink">
            <input
              id="new-local"
              value={address}
              onChange={(e) => {
                setTouched(true);
                setLocal(e.target.value.toLowerCase());
              }}
              className="h-9 min-w-0 flex-1 rounded-l-lg bg-sheet px-3 text-[14px] text-ink focus:outline-none"
              required
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
            />
            <span className="shrink-0 pr-3 text-[14px] text-ink-mute">@{domain}</span>
          </div>
        </div>
      </div>
      <p className="text-[12.5px] leading-relaxed text-ink-mute">{t("newHint")}</p>
      <ErrorText code={error} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryBtn} disabled={pending || !name.trim() || !address}>
          {t("create")}
        </button>
        <button type="button" className={secondaryBtn} onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

function AccountRow({
  a,
  domain,
  isMe,
  open,
  onToggle,
  onPassword,
}: {
  a: AccountView;
  domain: string;
  isMe: boolean;
  open: boolean;
  onToggle: () => void;
  onPassword: (r: { email: string; password: string }) => void;
}) {
  const t = useTranslations("admin.accounts");
  const locale = useLocale();
  const pct = a.quotaBytes ? Math.min(100, Math.round((a.usedBytes / a.quotaBytes) * 100)) : null;
  const panelId = `acc-${a.email.replace(/[^a-z0-9]/g, "-")}`;

  return (
    <li>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={panelId} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover">
        <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-[12.5px] font-medium text-primary-soft-ink">
          {(a.name || a.email).slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] text-ink">{a.name || a.email}</span>
          <span className="block truncate text-[12.5px] text-ink-mute">{a.email}</span>
        </span>
        <span className="hidden flex-wrap justify-end gap-1.5 sm:flex">
          {a.admin && <Badge tone="muted">{t("adminBadge")}</Badge>}
          {a.suspended && <Badge tone="warn">{t("suspended")}</Badge>}
          {a.twoFactor === true && <Badge tone="on">2FA</Badge>}
          {a.twoFactor === false && <Badge tone="off">{t("no2fa")}</Badge>}
        </span>
        <span className="hidden w-24 shrink-0 text-right text-[12.5px] text-ink-mute tabular-nums md:block">
          {formatBytes(a.usedBytes, locale)}
          {a.quotaBytes ? ` / ${formatBytes(a.quotaBytes, locale)}` : ""}
          {pct != null && (
            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line" aria-hidden>
              <span className={`block h-full rounded-full ${pct >= 90 ? "bg-danger" : "bg-primary"}`} style={{ width: `${pct}%` }} />
            </span>
          )}
        </span>
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-ink-mute transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id={panelId} className="border-t border-line bg-sheet-muted/40 px-4 py-4">
          {a.admin ? (
            <p className="text-[13px] leading-relaxed text-ink-mute">{t("adminAccount")}</p>
          ) : (
            <AccountDetails a={a} domain={domain} isMe={isMe} onPassword={onPassword} />
          )}
        </div>
      )}
    </li>
  );
}

function AccountDetails({ a, domain, isMe, onPassword }: { a: AccountView; domain: string; isMe: boolean; onPassword: (r: { email: string; password: string }) => void }) {
  const t = useTranslations("admin.accounts");
  const locale = useLocale();
  const { pending, error, run } = useAdminAction();
  const [name, setName] = useState(a.name);
  const [quota, setQuota] = useState(a.quotaBytes ? String(Math.round((a.quotaBytes / GB) * 10) / 10) : "");
  const [confirm, setConfirm] = useState<"password" | "2fa" | "delete" | null>(null);
  const slug = a.email.replace(/[^a-z0-9]/g, "-");

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(() => renameAccountAction(a.email, name));
          }}
        >
          <label htmlFor={`name-${slug}`} className="text-[12.5px] font-medium text-ink-soft">
            {t("name")}
          </label>
          <div className="mt-1.5 flex gap-2">
            <input id={`name-${slug}`} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} maxLength={120} />
            <button type="submit" className={secondaryBtn} disabled={pending || !name.trim() || name === a.name}>
              {t("save")}
            </button>
          </div>
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(() => setQuotaAction(a.email, quota.trim() === "" ? null : Number(quota.replace(",", "."))));
          }}
        >
          <label htmlFor={`quota-${slug}`} className="text-[12.5px] font-medium text-ink-soft">
            {t("quota")}
          </label>
          <div className="mt-1.5 flex gap-2">
            <div className="flex flex-1 items-center rounded-lg border border-line-strong focus-within:border-ink">
              <input
                id={`quota-${slug}`}
                value={quota}
                onChange={(e) => setQuota(e.target.value)}
                inputMode="decimal"
                placeholder={t("quotaDefault")}
                className="h-9 min-w-0 flex-1 rounded-l-lg bg-sheet px-3 text-[14px] text-ink placeholder:text-ink-mute focus:outline-none"
              />
              <span className="pr-3 text-[13px] text-ink-mute">GB</span>
            </div>
            <button type="submit" className={secondaryBtn} disabled={pending}>
              {t("save")}
            </button>
          </div>
          <p className="mt-1 text-[12px] text-ink-mute">{t("used", { used: formatBytes(a.usedBytes, locale) })}</p>
        </form>
      </div>

      <AddressList
        id={`alias-${slug}`}
        label={t("aliases")}
        values={a.aliases}
        placeholder={t("aliasPlaceholder", { domain })}
        suffix={`@${domain}`}
        pending={pending}
        onSave={(next) => run(() => setAliasesAction(a.email, next))}
      />

      {a.groups.length > 0 && (
        <p className="text-[12.5px] text-ink-mute">
          {t("memberOf")} <span className="text-ink-soft">{a.groups.join(", ")}</span>
        </p>
      )}

      <ErrorText code={error} />

      {confirm === "delete" ? (
        <ConfirmDelete
          id={`del-${slug}`}
          address={a.email}
          body={t("deleteBody", { email: a.email })}
          pending={pending}
          onCancel={() => setConfirm(null)}
          onConfirm={(typed) => run(() => deleteAccountAction(a.email, typed), () => setConfirm(null))}
        />
      ) : confirm ? (
        <div className="flex flex-col gap-2 rounded-xl border border-line bg-sheet px-4 py-3">
          <p className="text-[13.5px] leading-relaxed text-ink">{confirm === "password" ? t("resetBody", { email: a.email }) : t("reset2faBody", { email: a.email })}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primaryBtn}
              disabled={pending}
              onClick={() =>
                run(
                  () => (confirm === "password" ? resetPasswordAction(a.email) : resetTwoFactorAction(a.email)),
                  (r) => {
                    setConfirm(null);
                    onPassword({ email: a.email, password: r.password });
                  },
                )
              }
            >
              {confirm === "password" ? t("resetPassword") : t("reset2fa")}
            </button>
            <button type="button" className={secondaryBtn} onClick={() => setConfirm(null)}>
              {t("cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryBtn} disabled={pending} onClick={() => setConfirm("password")}>
            {t("resetPassword")}
          </button>
          {a.twoFactor !== false && (
            <button type="button" className={secondaryBtn} disabled={pending} onClick={() => setConfirm("2fa")}>
              {t("reset2fa")}
            </button>
          )}
          {!isMe && (
            <button type="button" className={secondaryBtn} disabled={pending} onClick={() => run(() => setSuspendedAction(a.email, !a.suspended))}>
              {a.suspended ? t("resume") : t("suspend")}
            </button>
          )}
          {!isMe && (
            <button type="button" className={dangerBtn} disabled={pending} onClick={() => setConfirm("delete")}>
              {t("delete")}
            </button>
          )}
        </div>
      )}
      {!confirm && !isMe && <p className="-mt-3 text-[12px] leading-relaxed text-ink-mute">{a.suspended ? t("suspendedHint") : t("suspendHint")}</p>}
    </div>
  );
}
