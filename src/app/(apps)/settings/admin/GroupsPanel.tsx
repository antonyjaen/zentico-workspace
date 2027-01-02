"use client";

// Groups are shared mailboxes (soporte@, ventas@): an address with its own mailbox that every
// member can open. Mailing lists (ListsPanel) only forward to their recipients.
import { ChevronDown, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { createGroupAction, deleteGroupAction, renameGroupAction, setGroupAliasesAction, setGroupMemberAction } from "./actions";
import { AddressList, ConfirmDelete, dangerBtn, ErrorText, formatBytes, inputClass, primaryBtn, secondaryBtn, useAdminAction } from "./ui";

export type GroupView = { id: string; email: string; name: string; usedBytes: number; aliases: string[]; members: string[] };

export function GroupsPanel({
  domain,
  groups,
  people,
  recommended,
}: {
  domain: string;
  groups: GroupView[];
  people: { email: string; name: string }[];
  /** Recommended shared mailboxes still free in the domain (address before the @). */
  recommended: string[];
}) {
  const t = useTranslations("admin.groups");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <section aria-labelledby="adm-groups" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <h2 id="adm-groups" className="text-[15px] font-medium text-ink">
            {t("title")}
          </h2>
          <p className="mt-0.5 text-[13px] leading-relaxed text-ink-mute">{t("intro")}</p>
        </div>
        {!creating && (
          <button type="button" className={primaryBtn} onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden />
            {t("new")}
          </button>
        )}
      </div>
      {creating && <NewGroup domain={domain} onDone={() => setCreating(false)} />}
      {recommended.length > 0 && <Recommended domain={domain} locals={recommended} />}
      {groups.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13.5px] text-ink-mute">{t("none")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {groups.map((g) => (
            <GroupRow key={g.id} g={g} domain={domain} people={people} open={open === g.id} onToggle={() => setOpen(open === g.id ? null : g.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Shared mailboxes most domains want, created in one click each (or all at once). */
function Recommended({ domain, locals }: { domain: string; locals: string[] }) {
  const t = useTranslations("admin.groups");
  const tr = useTranslations("admin.recommended");
  const { pending, error, run } = useAdminAction();
  const createAll = async () => {
    for (const l of locals) {
      const r = await createGroupAction(domain, l, tr(`names.${l}`));
      if (!r.ok) return r;
    }
    return { ok: true as const };
  };
  return (
    <div className="rounded-xl border border-line bg-sheet-muted px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="max-w-xl">
          <h3 className="text-[13.5px] font-medium text-ink">{tr("title")}</h3>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-mute">{tr("intro")}</p>
        </div>
        {locals.length > 1 && (
          <button type="button" className={secondaryBtn} disabled={pending} onClick={() => run(createAll)}>
            {tr("createAll")}
          </button>
        )}
      </div>
      <ul className="mt-2 flex flex-wrap gap-2">
        {locals.map((l) => (
          <li key={l}>
            <button
              type="button"
              disabled={pending}
              onClick={() => run(() => createGroupAction(domain, l, tr(`names.${l}`)))}
              title={tr(`why.${l}`)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-sheet px-2.5 text-[13px] text-ink transition-colors hover:bg-hover disabled:opacity-60"
            >
              <Plus size={14} aria-hidden className="text-ink-mute" />
              {l}@{domain}
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[12px] text-ink-mute">{t("recommendedHint")}</p>
      <div className="mt-1">
        <ErrorText code={error} />
      </div>
    </div>
  );
}

function NewGroup({ domain, onDone }: { domain: string; onDone: () => void }) {
  const t = useTranslations("admin.groups");
  const [name, setName] = useState("");
  const [local, setLocal] = useState("");
  const { pending, error, run } = useAdminAction();
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createGroupAction(domain, local, name), onDone);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="grp-name" className="text-[12.5px] font-medium text-ink-soft">
            {t("name")}
          </label>
          <input id="grp-name" value={name} onChange={(e) => setName(e.target.value)} className={`${inputClass} mt-1`} required maxLength={120} placeholder={t("namePlaceholder")} />
        </div>
        <div>
          <label htmlFor="grp-local" className="text-[12.5px] font-medium text-ink-soft">
            {t("address")}
          </label>
          <div className="mt-1 flex items-center rounded-lg border border-line-strong focus-within:border-ink">
            <input
              id="grp-local"
              value={local}
              onChange={(e) => setLocal(e.target.value.toLowerCase())}
              className="h-9 min-w-0 flex-1 rounded-l-lg bg-sheet px-3 text-[14px] text-ink focus:outline-none"
              required
              maxLength={64}
              placeholder="ventas"
              spellCheck={false}
              autoComplete="off"
            />
            <span className="shrink-0 pr-3 text-[14px] text-ink-mute">@{domain}</span>
          </div>
        </div>
      </div>
      <ErrorText code={error} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryBtn} disabled={pending || !name.trim() || !local.trim()}>
          {t("create")}
        </button>
        <button type="button" className={secondaryBtn} onClick={onDone}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

function GroupRow({ g, domain, people, open, onToggle }: { g: GroupView; domain: string; people: { email: string; name: string }[]; open: boolean; onToggle: () => void }) {
  const t = useTranslations("admin.groups");
  const locale = useLocale();
  const { pending, error, run } = useAdminAction();
  const [name, setName] = useState(g.name);
  const [adding, setAdding] = useState("");
  const [deleting, setDeleting] = useState(false);
  const candidates = people.filter((p) => !g.members.includes(p.email));
  const nameOf = (email: string) => people.find((p) => p.email === email)?.name || email;

  return (
    <li>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={`grp-${g.id}`} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] text-ink">{g.name}</span>
          <span className="block truncate text-[12.5px] text-ink-mute">{g.email}</span>
        </span>
        <span className="shrink-0 text-[12.5px] text-ink-mute tabular-nums">{t("memberCount", { count: g.members.length })}</span>
        <span className="hidden w-20 shrink-0 text-right text-[12.5px] text-ink-mute tabular-nums sm:block">{formatBytes(g.usedBytes, locale)}</span>
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-ink-mute transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id={`grp-${g.id}`} className="flex flex-col gap-5 border-t border-line bg-sheet-muted/40 px-4 py-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() => renameGroupAction(g.id, name));
            }}
          >
            <label htmlFor={`grp-name-${g.id}`} className="text-[12.5px] font-medium text-ink-soft">
              {t("name")}
            </label>
            <div className="mt-1.5 flex max-w-md gap-2">
              <input id={`grp-name-${g.id}`} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} maxLength={120} />
              <button type="submit" className={secondaryBtn} disabled={pending || !name.trim() || name === g.name}>
                {t("save")}
              </button>
            </div>
          </form>

          <div>
            <p className="text-[12.5px] font-medium text-ink-soft">{t("members")}</p>
            {g.members.length === 0 ? (
              <p className="mt-1 text-[13px] text-ink-mute">{t("noMembers")}</p>
            ) : (
              <ul className="mt-1.5 divide-y divide-line rounded-lg border border-line bg-sheet">
                {g.members.map((m) => (
                  <li key={m} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[13.5px] text-ink">{nameOf(m)}</span>
                      <span className="block truncate text-[12px] text-ink-mute">{m}</span>
                    </span>
                    <button type="button" className="text-[12.5px] text-ink-mute hover:text-danger" disabled={pending} onClick={() => run(() => setGroupMemberAction(g.id, m, false))}>
                      {t("removeMember")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {candidates.length > 0 && (
              <form
                className="mt-2 flex max-w-md gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (adding) run(() => setGroupMemberAction(g.id, adding, true), () => setAdding(""));
                }}
              >
                <label htmlFor={`grp-add-${g.id}`} className="sr-only">
                  {t("addMember")}
                </label>
                <select id={`grp-add-${g.id}`} value={adding} onChange={(e) => setAdding(e.target.value)} className={inputClass}>
                  <option value="">{t("pickPerson")}</option>
                  {candidates.map((p) => (
                    <option key={p.email} value={p.email}>
                      {p.name ? `${p.name} · ${p.email}` : p.email}
                    </option>
                  ))}
                </select>
                <button type="submit" className={secondaryBtn} disabled={pending || !adding}>
                  {t("addMember")}
                </button>
              </form>
            )}
          </div>

          <AddressList
            id={`grp-alias-${g.id}`}
            label={t("aliases")}
            values={g.aliases}
            placeholder={t("aliasPlaceholder", { domain })}
            suffix={`@${domain}`}
            pending={pending}
            onSave={(next) => run(() => setGroupAliasesAction(g.id, next))}
          />

          <ErrorText code={error} />
          {deleting ? (
            <ConfirmDelete
              id={`grp-del-${g.id}`}
              address={g.email}
              body={t("deleteBody", { email: g.email })}
              pending={pending}
              onCancel={() => setDeleting(false)}
              onConfirm={(typed) => run(() => deleteGroupAction(g.id, typed), () => setDeleting(false))}
            />
          ) : (
            <div>
              <button type="button" className={dangerBtn} disabled={pending} onClick={() => setDeleting(true)}>
                {t("delete")}
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
