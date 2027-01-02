"use client";

// Assistant attachments: files and photos added to a message. Each one is uploaded to the user's
// Drive right away (Asistente/Adjuntos, /api/assistant/attach); the message then carries a line
// "📎 <name> (drive:<id>)" per file, which the agent reads with its Drive tools and the chat shows
// as a chip (a thumbnail for images).
import { Camera, FileText, Loader2, Paperclip, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

export type Attachment = { key: string; name: string; type: string; size: number; id?: string; failed?: boolean };

const LINE = /^📎 (.+) \(drive:([A-Za-z0-9_-]{1,255})\)$/;

/** The text to send: what was written plus one line per uploaded attachment. */
export function withAttachments(text: string, atts: Attachment[], fallback: string): string {
  const lines = atts.filter((a) => a.id).map((a) => `📎 ${a.name.replace(/[()\n]/g, " ")} (drive:${a.id})`);
  if (!lines.length) return text;
  return `${text || fallback}\n\n${lines.join("\n")}`;
}

/** Uploads one file to Drive; resolves to its id, or null when it failed. */
export async function uploadAttachment(file: File): Promise<string | null> {
  try {
    const res = await fetch(`/api/assistant/attach?name=${encodeURIComponent(file.name || "archivo")}`, {
      method: "POST",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!res.ok) return null;
    return ((await res.json()) as { id?: string }).id ?? null;
  } catch {
    return null;
  }
}

const isImage = (type: string) => type.startsWith("image/");
const fileSrc = (id: string) => `/api/drive/file/${encodeURIComponent(id)}`;

/** Chips of the attachments waiting in the composer (uploading, ready or failed). */
export function PendingAttachments({ items, onRemove }: { items: Attachment[]; onRemove: (key: string) => void }) {
  const t = useTranslations("assistant.attach");
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-2 px-1 pb-2">
      {items.map((a) => (
        <li
          key={a.key}
          className={`flex h-10 max-w-[15rem] items-center gap-2 rounded-xl border pr-1 pl-1.5 text-[12.5px] ${a.failed ? "border-danger/40 text-danger" : "border-line bg-sheet-muted text-ink"}`}
        >
          {a.id && isImage(a.type) ? (
            // eslint-disable-next-line @next/next/no-img-element -- a Drive file behind the auth proxy
            <img src={fileSrc(a.id)} alt="" className="h-7 w-7 shrink-0 rounded-md object-cover" />
          ) : (
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-sheet text-ink-mute">
              {a.id || a.failed ? <FileText size={14} aria-hidden /> : <Loader2 size={14} aria-hidden className="animate-spin" />}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate" title={a.name}>
            {a.failed ? t("failed", { name: a.name }) : a.name}
          </span>
          <button type="button" onClick={() => onRemove(a.key)} className="icon-btn h-7 w-7 shrink-0" aria-label={t("remove", { name: a.name })} title={t("remove", { name: a.name })}>
            <X size={13} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A sent message's text, with its attachment lines shown as chips (thumbnails for images). */
export function MessageText({ text }: { text: string }) {
  const lines = text.split("\n");
  const files = lines.map((l) => LINE.exec(l.trim())).filter((m): m is RegExpExecArray => !!m);
  if (!files.length) return <>{text}</>;
  const body = lines
    .filter((l) => !LINE.test(l.trim()))
    .join("\n")
    .trim();
  return (
    <>
      {body}
      <span className={`flex flex-wrap gap-2 ${body ? "mt-2" : ""}`}>
        {files.map(([, name, id]) => (
          <a key={id} href={fileSrc(id)} target="_blank" rel="noreferrer" title={name} className="flex max-w-[14rem] items-center gap-2 rounded-xl bg-sheet/70 p-1 pr-2.5 text-[12.5px] text-ink hover:bg-sheet">
            {/\.(png|jpe?g|gif|webp|avif|heic)$/i.test(name) ? (
              // eslint-disable-next-line @next/next/no-img-element -- a Drive file behind the auth proxy
              <img src={fileSrc(id)} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" />
            ) : (
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-sheet-muted text-ink-mute">
                <FileText size={15} aria-hidden />
              </span>
            )}
            <span className="truncate">{name}</span>
          </a>
        ))}
      </span>
    </>
  );
}

/** "+" button: upload files, or take a photo (the phone camera, or the webcam on a computer). */
export function AttachButton({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => void }) {
  const t = useTranslations("assistant.attach");
  const [open, setOpen] = useState(false);
  const [camera, setCamera] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const phoneCamera = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const takePhoto = () => {
    setOpen(false);
    // Phones and tablets: their own camera app. Computers: the webcam in a dialog.
    if (window.matchMedia("(pointer: coarse)").matches) phoneCamera.current?.click();
    else setCamera(true);
  };
  const picked = (list: FileList | null) => {
    if (list?.length) onFiles([...list]);
  };
  const item = "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] text-ink hover:bg-hover";

  return (
    <div ref={box} className="relative shrink-0 self-end">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("add")}
        title={t("add")}
        className="grid h-9 w-9 place-items-center rounded-full text-ink-soft transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
      >
        <Plus size={18} aria-hidden />
      </button>
      {open && (
        <div role="menu" className="pop absolute bottom-11 left-0 z-30 w-52 p-1">
          <button type="button" role="menuitem" className={item} onClick={() => (setOpen(false), files.current?.click())}>
            <Paperclip size={15} aria-hidden className="text-ink-mute" />
            {t("upload")}
          </button>
          <button type="button" role="menuitem" className={item} onClick={takePhoto}>
            <Camera size={15} aria-hidden className="text-ink-mute" />
            {t("photo")}
          </button>
        </div>
      )}
      <input ref={files} type="file" multiple hidden onChange={(e) => (picked(e.target.files), (e.target.value = ""))} />
      <input ref={phoneCamera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => (picked(e.target.files), (e.target.value = ""))} />
      {camera && (
        <CameraDialog
          onClose={() => setCamera(false)}
          onPhoto={(f) => {
            setCamera(false);
            onFiles([f]);
          }}
        />
      )}
    </div>
  );
}

/** The webcam in a dialog: a live preview and a shutter; the photo becomes a JPEG file. */
function CameraDialog({ onClose, onPhoto }: { onClose: () => void; onPhoto: (f: File) => void }) {
  const t = useTranslations("assistant.attach");
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "user", width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((tr) => tr.stop());
        stream = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch(() => setError(true));
    if (!navigator.mediaDevices) setError(true);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      stopped = true;
      stream?.getTracks().forEach((tr) => tr.stop());
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const shoot = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")?.drawImage(v, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
        onPhoto(new File([blob], `foto-${stamp}.jpg`, { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.9,
    );
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={t("photo")} className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onMouseDown={onClose}>
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-sheet" onMouseDown={(e) => e.stopPropagation()}>
        {error ? (
          <p className="px-5 py-8 text-center text-[14px] text-ink-soft">{t("cameraError")}</p>
        ) : (
          <video ref={video} autoPlay playsInline muted className="aspect-video w-full bg-black object-cover" />
        )}
        <div className="flex items-center justify-end gap-2 px-4 py-3">
          <button type="button" onClick={onClose} className="inline-flex h-9 items-center rounded-lg border border-line-strong px-3.5 text-[13.5px] text-ink-soft hover:bg-hover">
            {t("cancel")}
          </button>
          {!error && (
            <button type="button" onClick={shoot} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13.5px] font-medium text-primary-ink hover:bg-primary-hover">
              <Camera size={15} aria-hidden />
              {t("shoot")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
