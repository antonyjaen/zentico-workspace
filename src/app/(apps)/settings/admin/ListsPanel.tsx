"use client";

// Mailing lists: an address that forwards each message to its recipients (inside or outside the
// domain). Unlike groups they have no mailbox of their own.
import { ChevronDown, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { createListAction, deleteListAction, updateListAction } from "./actions";
import { AddressList, ConfirmDelete, dangerBtn, ErrorText, inputClass, primaryBtn, secondaryBtn, useAdminAction } from "./ui";

export type ListView = { id: string; email: string; name: string; aliases: string[]; recipients: string[] };

export function ListsPanel({ domain, lists, unavailable }: { domain: string; lists: ListView[]; unavailable: boolean }) {
  const t = useTranslations("admin.lists");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <section aria-labelledby="adm-lists" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <h2 id="adm-lists" className="text-[15px] font-medium text-ink">
            {t("title")}
          </h2>
          <p className="mt-0.5 text-[13px] leading-relaxed text-ink-mute">{t("intro")}</p>
        </div>
        {!creating && !unavailable && (
          <button type="button" className={primaryBtn} onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden />
            {t("new")}
          </button>
        )}
      </div>
      {unavailable ? (
        <p className="rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-[13.5px] leading-relaxed text-ink">{t("unavailable")}</p>
      ) : (
        <>
          {creating && <NewList domain={domain} onDone={() => setCreating(false)} />}
          {lists.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13.5px] text-ink-mute">{t("none")}</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {lists.map((l) => (
                <ListRow key={l.id} l={l} open={open === l.id} onToggle={() => setOpen(open === l.id ? null : l.id)} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function NewList({ domain, onDone }: { domain: string; onDone: () => void }) {
  const t = useTranslations("admin.lists");
  const [name, setName] = useState("");
  const [local, setLocal] = useState("");
  const [recipients, setRecipients] = useState<string[]>([]);
  const { pending, error, run } = useAdminAction();
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createListAction(domain, local, name, recipients), onDone);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="list-name" className="text-[12.5px] font-medium text-ink-soft">
            {t("name")}
          </label>
          <input id="list-name" value={name} onChange={(e) => setName(e.target.value)} className={`${inputClass} mt-1`} required maxLength={120} placeholder={t("namePlaceholder")} />
        </div>
        <div>
          <label htmlFor="list-local" className="text-[12.5px] font-medium text-ink-soft">
            {t("address")}
          </label>
          <div className="mt-1 flex items-center rounded-lg border border-line-strong focus-within:border-ink">
            <input
              id="list-local"
              value={local}
              onChange={(e) => setLocal(e.target.value.toLowerCase())}
              className="h-9 min-w-0 flex-1 rounded-l-lg bg-sheet px-3 text-[14px] text-ink focus:outline-none"
              required
              maxLength={64}
              placeholder="equipo"
              spellCheck={false}
              autoComplete="off"
            />
            <span className="shrink-0 pr-3 text-[14px] text-ink-mute">@{domain}</span>
          </div>
        </div>
      </div>
      <AddressList id="list-new-recipients" label={t("recipients")} values={recipients} placeholder={t("recipientPlaceholder")} pending={pending} onSave={setRecipients} />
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

function ListRow({ l, open, onToggle }: { l: ListView; open: boolean; onToggle: () => void }) {
  const t = useTranslations("admin.lists");
  const { pending, error, run } = useAdminAction();
  const [name, setName] = useState(l.name);
  const [deleting, setDeleting] = useState(false);
  return (
    <li>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={`list-${l.id}`} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] text-ink">{l.name}</span>
          <span className="block truncate text-[12.5px] text-ink-mute">{l.email}</span>
        </span>
        <span className="shrink-0 text-[12.5px] text-ink-mute tabular-nums">{t("recipientCount", { count: l.recipients.length })}</span>
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-ink-mute transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id={`list-${l.id}`} className="flex flex-col gap-5 border-t border-line bg-sheet-muted/40 px-4 py-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() => updateListAction(l.id, { name }));
            }}
          >
            <label htmlFor={`list-name-${l.id}`} className="text-[12.5px] font-medium text-ink-soft">
              {t("name")}
            </label>
            <div className="mt-1.5 flex max-w-md gap-2">
              <input id={`list-name-${l.id}`} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} maxLength={120} />
              <button type="submit" className={secondaryBtn} disabled={pending || !name.trim() || name === l.name}>
                {t("save")}
              </button>
            </div>
          </form>
          <AddressList
            id={`list-rcpt-${l.id}`}
            label={t("recipients")}
            values={l.recipients}
            placeholder={t("recipientPlaceholder")}
            pending={pending}
            onSave={(next) => run(() => updateListAction(l.id, { recipients: next }))}
          />
          <ErrorText code={error} />
          {deleting ? (
            <ConfirmDelete
              id={`list-del-${l.id}`}
              address={l.email}
              body={t("deleteBody", { email: l.email })}
              pending={pending}
              onCancel={() => setDeleting(false)}
              onConfirm={() => run(() => deleteListAction(l.id), () => setDeleting(false))}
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
