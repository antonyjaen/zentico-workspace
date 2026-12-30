"use client";

import { Bold, Code2, Italic, Link2, List, RemoveFormatting, Underline } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { sanitizeHtml } from "@/lib/html-signature";

/**
 * Minimal contentEditable rich-text editor (no deps). The initial HTML must already be
 * sanitized; the server sanitizes again on save. Pastes are inserted as plain text; the HTML view
 * takes markup as is (e.g. a signature from a generator), sanitized with the server's allowlist.
 */
export function RichEditor({
  initialHtml,
  onChange,
  label,
  minHeight = 120,
}: {
  initialHtml: string;
  onChange: (html: string, text: string) => void;
  label: string;
  minHeight?: number;
}) {
  const t = useTranslations("mailSettings.editor");
  const ref = useRef<HTMLDivElement>(null);
  // The markup being edited in the HTML view, or null in the visual one.
  const [source, setSource] = useState<string | null>(null);

  useEffect(() => {
    if (ref.current) ref.current.innerHTML = initialHtml;
    // Only on mount: the editor owns its DOM afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const empty = !el.textContent?.trim() && !el.querySelector("img");
    onChange(empty ? "" : el.innerHTML, empty ? "" : el.innerText);
  };

  const plainOf = (html: string) => new DOMParser().parseFromString(html, "text/html").body.innerText?.trim() ?? "";

  const editSource = (raw: string) => {
    setSource(raw);
    const clean = sanitizeHtml(raw);
    const text = plainOf(clean);
    const empty = !text && !/<img/i.test(clean);
    onChange(empty ? "" : clean, empty ? "" : text);
  };

  const toggleSource = () => {
    const el = ref.current;
    if (source === null) {
      setSource(el?.innerHTML ?? "");
      return;
    }
    if (el) el.innerHTML = sanitizeHtml(source);
    setSource(null);
    emit();
  };

  const exec = (cmd: string, value?: string) => {
    ref.current?.focus();
    document.execCommand(cmd, false, value);
    emit();
  };

  const tools = [
    { icon: Bold, label: t("bold"), run: () => exec("bold") },
    { icon: Italic, label: t("italic"), run: () => exec("italic") },
    { icon: Underline, label: t("underline"), run: () => exec("underline") },
    { icon: List, label: t("list"), run: () => exec("insertUnorderedList") },
    {
      icon: Link2,
      label: t("link"),
      run: () => {
        const url = window.prompt(t("linkPrompt"), "https://");
        if (url && /^(https?:\/\/|mailto:)/i.test(url.trim())) exec("createLink", url.trim());
      },
    },
    { icon: RemoveFormatting, label: t("clear"), run: () => exec("removeFormat") },
  ];

  return (
    <div className="overflow-hidden rounded-md border border-line-strong focus-within:border-ink">
      <div role="toolbar" aria-label={label} className="flex flex-wrap items-center gap-0.5 border-b border-line bg-sheet-muted px-1 py-1">
        {tools.map(({ icon: Icon, label: l, run }) => (
          <button
            key={l}
            type="button"
            title={l}
            aria-label={l}
            disabled={source !== null}
            onMouseDown={(e) => e.preventDefault()}
            onClick={run}
            className="icon-btn h-9 w-9 disabled:opacity-40 sm:h-7 sm:w-7"
          >
            <Icon size={15} aria-hidden />
          </button>
        ))}
        <button
          type="button"
          aria-pressed={source !== null}
          title={t("htmlView")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleSource}
          className={`ml-auto inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium sm:h-7 ${source !== null ? "bg-primary-soft text-primary-soft-ink" : "text-ink-soft hover:bg-hover hover:text-ink"}`}
        >
          <Code2 size={14} aria-hidden />
          HTML
        </button>
      </div>
      {source !== null && (
        <textarea
          aria-label={t("htmlView")}
          value={source}
          onChange={(e) => editSource(e.target.value)}
          spellCheck={false}
          placeholder={t("htmlPlaceholder")}
          style={{ minHeight }}
          className="block max-h-[360px] w-full resize-y bg-sheet px-3 py-2 font-mono text-[12.5px] leading-relaxed text-ink outline-none"
        />
      )}
      <div
        ref={ref}
        role="textbox"
        aria-multiline
        aria-label={label}
        contentEditable
        suppressContentEditableWarning
        onInput={emit}
        onBlur={emit}
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
          emit();
        }}
        hidden={source !== null}
        style={{ minHeight }}
        className="max-h-[360px] overflow-y-auto bg-sheet px-3 py-2 text-[14px] leading-relaxed text-ink outline-none [&_a]:text-accent [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
      />
    </div>
  );
}
