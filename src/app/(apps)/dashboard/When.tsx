"use client";

// A time shown in the viewer's own zone and language (the server renders in its own zone).
import { useLocale } from "next-intl";
import { useEffect, useState } from "react";

const FORMATS: Record<"date" | "datetime" | "day", Intl.DateTimeFormatOptions> = {
  date: { day: "numeric", month: "short" },
  datetime: { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  day: { weekday: "narrow" },
};

export function When({ at, format = "date", utcDay = false }: { at: number; format?: keyof typeof FORMATS; utcDay?: boolean }) {
  const locale = useLocale();
  const [text, setText] = useState("");
  useEffect(() => {
    setText(new Intl.DateTimeFormat(locale, { ...FORMATS[format], ...(utcDay ? { timeZone: "UTC" } : {}) }).format(at));
  }, [at, format, locale, utcDay]);
  return <time dateTime={new Date(at).toISOString()}>{text}</time>;
}

/** "3 h ago", "2 days ago" in the viewer's language. */
export function Ago({ at }: { at: number }) {
  const locale = useLocale();
  const [text, setText] = useState("");
  useEffect(() => {
    const s = Math.round((at - Date.now()) / 1000);
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    const abs = Math.abs(s);
    setText(
      abs < 3600 ? rtf.format(Math.round(s / 60), "minute") : abs < 86_400 ? rtf.format(Math.round(s / 3600), "hour") : rtf.format(Math.round(s / 86_400), "day"),
    );
  }, [at, locale]);
  return <time dateTime={new Date(at).toISOString()}>{text}</time>;
}
