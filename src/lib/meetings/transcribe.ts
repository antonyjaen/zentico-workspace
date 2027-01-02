// Transcription through a self-hosted Whisper server with an OpenAI-compatible API
// (e.g. speaches / faster-whisper-server): POST {WHISPER_URL}/v1/audio/transcriptions. Server-only.
// No ffmpeg here: every speaker segment is sent as its own file and its timestamps are shifted
// by the segment's offset from the start of the meeting.
import { readFile } from "node:fs/promises";
import { clock, type MeetingSummary, type TranscriptSegment } from "@/app/(apps)/meet/recording";

export type WhisperConfig = { url: string; model: string; language: string | null };

export function whisperConfig(): WhisperConfig | null {
  const url = process.env.WHISPER_URL?.trim();
  if (!url || !/^https?:\/\//.test(url)) return null;
  const language = process.env.WHISPER_LANGUAGE?.trim().toLowerCase() || null;
  return {
    url: url.replace(/\/+$/, ""),
    model: process.env.WHISPER_MODEL?.trim() || "Systran/faster-whisper-small",
    language: language && /^[a-z]{2,3}$/.test(language) ? language : null,
  };
}

/**
 * Live clips (push-to-talk commands and "listens to the meeting" chunks): a small, fast model, since
 * the big one (~11 s per clip on a 4-core CPU, plus ~20 s to load after 5 idle minutes) made the
 * assistant wait. Recordings keep WHISPER_MODEL. WHISPER_LIVE_MODEL overrides.
 */
export function liveWhisperConfig(): WhisperConfig | null {
  const cfg = whisperConfig();
  return cfg && { ...cfg, model: process.env.WHISPER_LIVE_MODEL?.trim() || "Systran/faster-whisper-small" };
}

/** One second of silence, 16 kHz mono WAV: enough to make the server load a model. */
function silentWav(): Uint8Array {
  const rate = 16000;
  const samples = rate;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples * 2, 40);
  return new Uint8Array(buf);
}

const gw = globalThis as typeof globalThis & { __zwWhisperWarm?: { at: number; inflight: boolean } };
const warm = (gw.__zwWhisperWarm ??= { at: 0, inflight: false });
/** The Whisper server unloads an idle model after 5 minutes: touch it a bit more often. */
const WARM_EVERY_MS = 4 * 60_000;

/** Loads (or keeps loaded) the live model so the next command doesn't wait for it. Never throws. */
export async function warmLiveModel(): Promise<void> {
  const cfg = liveWhisperConfig();
  if (!cfg || warm.inflight || Date.now() - warm.at < WARM_EVERY_MS) return;
  warm.inflight = true;
  try {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(silentWav())], { type: "audio/wav" }), "warm.wav");
    form.set("model", cfg.model);
    form.set("response_format", "json");
    form.set("vad_filter", "false");
    const res = await fetch(`${cfg.url}/v1/audio/transcriptions`, { method: "POST", body: form, cache: "no-store", signal: AbortSignal.timeout(120_000) });
    if (res.ok) warm.at = Date.now();
    else console.error("[whisper] warming the live model answered", res.status);
  } catch (e) {
    console.error("[whisper] warming the live model failed:", e instanceof Error ? e.message : e);
  } finally {
    warm.inflight = false;
  }
}

/** A live clip was just transcribed: the model is loaded, no need to warm it for a while. */
export const noteLiveModelUsed = () => void (warm.at = Date.now());

type WhisperSegment = {
  start?: number;
  end?: number;
  text?: string;
  no_speech_prob?: number;
  avg_logprob?: number;
  compression_ratio?: number;
};

/** Long recordings take a while on CPU; allow up to an hour per segment. */
const REQUEST_TIMEOUT_MS = 60 * 60_000;

const filename = (mime: string) =>
  mime === "audio/ogg" ? "audio.ogg" : mime === "audio/mp4" ? "audio.m4a" : mime === "audio/wav" ? "audio.wav" : "audio.webm";

/** Transcribes one audio file; returns segments relative to the start of that file. */
export async function transcribeFile(
  cfg: WhisperConfig,
  path: string,
  mime: string,
  language: string | null = null,
): Promise<TranscriptSegment[]> {
  const audio = await readFile(path);
  return (await transcribeAudio(cfg, audio, mime, { timeoutMs: REQUEST_TIMEOUT_MS, language })).segments;
}

/**
 * Transcribes audio held in memory (nothing is written to disk). `prompt` biases recognition
 * towards expected words (e.g. "Claude"); `duration` is the audio length in seconds when known.
 */
export async function transcribeAudio(
  cfg: WhisperConfig,
  audio: Uint8Array,
  mime: string,
  opts: { timeoutMs: number; prompt?: string; language?: string | null },
): Promise<{ segments: TranscriptSegment[]; duration: number | null; language: string | null }> {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(audio)], { type: mime }), filename(mime));
  form.set("model", cfg.model);
  form.set("response_format", "verbose_json");
  form.set("temperature", "0");
  const language = opts.language ?? cfg.language;
  if (language) form.set("language", language);
  if (opts.prompt) form.set("prompt", opts.prompt);
  // Silero VAD before decoding: silent or noise-only audio returns in well under a second instead of
  // a full ~10 s CPU pass, and Whisper no longer invents text ("Thank you.") on silence.
  form.set("vad_filter", "true");

  const res = await fetch(`${cfg.url}/v1/audio/transcriptions`, {
    method: "POST",
    body: form,
    cache: "no-store",
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Whisper ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  const body = (await res.json()) as { segments?: WhisperSegment[]; text?: string; duration?: number; language?: string };
  const segments = Array.isArray(body.segments) ? body.segments : [];
  const duration = typeof body.duration === "number" && Number.isFinite(body.duration) ? body.duration : null;
  const detected = typeof body.language === "string" ? toIso(body.language) : null;
  return { segments: cleanSegments(segments), duration, language: language ?? detected };
}

function cleanSegments(segments: WhisperSegment[]): TranscriptSegment[] {
  return segments
    .filter(
      (s) =>
        typeof s.text === "string" &&
        s.text.trim() &&
        // Whisper invents text on silence (muted mics are recorded too): drop likely hallucinations.
        // (Whisper's own no-speech rule, plus near-certain silence regardless of confidence.)
        !((s.no_speech_prob ?? 0) > 0.6 && (s.avg_logprob ?? 0) < -1) &&
        (s.no_speech_prob ?? 0) < 0.9 &&
        (s.compression_ratio ?? 0) < 2.6,
    )
    .map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || Number(s.start) || 0, speaker: "", text: s.text!.trim() }));
}

/** Merges everyone's segments into one timeline. */
export function mergeSegments(parts: { speaker: string; offsetSeconds: number; segments: TranscriptSegment[] }[]): TranscriptSegment[] {
  const round = (n: number) => Math.round(n * 100) / 100;
  return parts
    .flatMap((p) =>
      p.segments.map((s) => ({
        start: round(s.start + p.offsetSeconds),
        end: round(s.end + p.offsetSeconds),
        speaker: p.speaker,
        text: s.text,
      })),
    )
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

export function formatWhen(iso: string, timeZone: string | null): { date: string; time: string } {
  const opts = (tz: string | undefined): Intl.DateTimeFormatOptions => ({
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", opts(timeZone ?? undefined)).formatToParts(new Date(iso));
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", opts("UTC")).formatToParts(new Date(iso));
  }
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
  return { date: `${p("year")}-${p("month")}-${p("day")}`, time: `${p("hour")}:${p("minute")}` };
}

/** Markdown transcript: header, then "**[mm:ss] Name:** text" lines (same speaker runs joined). */
export function toMarkdown(meeting: MeetingSummary, segments: TranscriptSegment[], timeZone: string | null): string {
  const { date, time } = formatWhen(meeting.startedAt, timeZone);
  const lines = [
    `# ${meeting.title}`,
    "",
    `- **Date:** ${date} ${time}${timeZone ? ` (${timeZone})` : " (UTC)"}`,
    `- **Room:** ${meeting.room}`,
    `- **Duration:** ${meeting.durationSeconds != null ? clock(meeting.durationSeconds) : "—"}`,
    `- **Participants:** ${meeting.participants.map((p) => (p.name && p.name !== p.email ? `${p.name} <${p.email}>` : p.email)).join(", ")}`,
    `- **Recorded by:** ${meeting.startedByName}`,
    "",
    "## Transcript",
    "",
  ];
  if (!segments.length) lines.push("_No speech was detected._");
  let current: { start: number; end: number; speaker: string; text: string[] } | null = null;
  const flush = () => {
    if (current) lines.push(`**[${clock(current.start)}] ${current.speaker}:** ${current.text.join(" ")}`, "");
  };
  for (const s of segments) {
    if (current && current.speaker === s.speaker && s.start - current.end < 4) {
      current.text.push(s.text);
      current.end = Math.max(current.end, s.end);
    } else {
      flush();
      current = { start: s.start, end: s.end, speaker: s.speaker, text: [s.text] };
    }
  }
  flush();
  return lines.join("\n").trimEnd() + "\n";
}

/** Whisper reports either ISO codes ("es") or names ("spanish"); normalize the common ones. */
function toIso(lang: string): string | null {
  const l = lang.trim().toLowerCase();
  if (/^[a-z]{2,3}$/.test(l)) return l;
  const names: Record<string, string> = { spanish: "es", english: "en", portuguese: "pt", french: "fr", german: "de", italian: "it" };
  return names[l] ?? null;
}
