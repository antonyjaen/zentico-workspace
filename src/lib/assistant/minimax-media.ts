// MiniMax media generation for the Assistant: images (image-01), speech (T2A v2) and video
// (Hailuo, asynchronous). Same key as the built-in assistant: the user's own, else their
// organization's, else the server's (lib/mcp/hosted apiKeyFor). Server-only; keys never logged.
// Docs: platform.minimax.io/docs/api-reference (image-generation-t2i, speech-t2a-http,
// video-generation-t2v / -i2v / -query, file-management-retrieve).
import { apiKeyFor } from "../mcp/hosted";

const BASE = "https://api.minimax.io";

export class MediaError extends Error {}

type BaseResp = { base_resp?: { status_code?: number; status_msg?: string } };

const REASONS: Record<number, string> = {
  1002: "MiniMax is rate limiting this key; try again in a moment.",
  1004: "MiniMax rejected the API key.",
  1008: "The MiniMax account has no balance left.",
  1026: "MiniMax refused the prompt as sensitive content.",
  1027: "MiniMax flagged the result as sensitive content.",
  1042: "The text has too many characters MiniMax can't read.",
  2013: "MiniMax rejected the parameters.",
  2049: "The MiniMax API key is not valid.",
};

async function keyOf(email: string): Promise<string> {
  const { key } = await apiKeyFor(email);
  if (!key) throw new MediaError("No MiniMax API key: the user or their organization must add one (Settings → Integrations, or Administration → Assistant).");
  return key;
}

async function call<T extends BaseResp>(email: string, path: string, init: { method?: string; body?: unknown; timeoutMs: number }): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? "POST",
    headers: { Authorization: `Bearer ${await keyOf(email)}`, "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as T | null;
  const code = json?.base_resp?.status_code ?? (res.ok ? 0 : -1);
  if (!res.ok || code !== 0) {
    throw new MediaError(REASONS[code] ?? `MiniMax error ${code > 0 ? code : res.status}${json?.base_resp?.status_msg ? `: ${json.base_resp.status_msg}` : ""}`);
  }
  return json as T;
}

/* -------------------------------------------------------------------- images */

export const ASPECT_RATIOS = ["1:1", "16:9", "4:3", "3:2", "2:3", "3:4", "9:16", "21:9"] as const;

/** JPEG bytes of each generated image. `reference`: a data URI of a person/character to keep. */
export async function generateImages(
  email: string,
  o: { prompt: string; aspectRatio: (typeof ASPECT_RATIOS)[number]; n: number; reference?: string },
): Promise<Buffer[]> {
  const r = await call<BaseResp & { data?: { image_base64?: string[] } }>(email, "/v1/image_generation", {
    timeoutMs: 170_000,
    body: {
      model: "image-01",
      prompt: o.prompt.slice(0, 1500),
      aspect_ratio: o.aspectRatio,
      response_format: "base64",
      n: o.n,
      prompt_optimizer: true,
      ...(o.reference ? { subject_reference: [{ type: "character", image_file: o.reference }] } : {}),
    },
  });
  const images = (r.data?.image_base64 ?? []).map((b) => Buffer.from(b, "base64")).filter((b) => b.length > 0);
  if (!images.length) throw new MediaError("MiniMax returned no image.");
  return images;
}

/* -------------------------------------------------------------------- speech */

export const VOICES = {
  Spanish_SereneWoman: "Spanish",
  Spanish_ConfidentWoman: "Spanish",
  Spanish_Narrator: "Spanish",
  Spanish_ThoughtfulMan: "Spanish",
  Spanish_CaptivatingStoryteller: "Spanish",
  English_Graceful_Lady: "English",
  English_expressive_narrator: "English",
  English_Persuasive_Man: "English",
  English_radiant_girl: "English",
} as const;
export type VoiceId = keyof typeof VOICES;

/** MP3 bytes of `text` read by `voice`, and its length in ms when MiniMax says. */
export async function generateSpeech(email: string, o: { text: string; voice: VoiceId; speed: number }): Promise<{ audio: Buffer; ms: number | null }> {
  const r = await call<BaseResp & { data?: { audio?: string } | null; extra_info?: { audio_length?: number } }>(email, "/v1/t2a_v2", {
    timeoutMs: 170_000,
    body: {
      model: "speech-2.8-hd",
      text: o.text.slice(0, 9000),
      stream: false,
      output_format: "hex",
      voice_setting: { voice_id: o.voice, speed: o.speed, vol: 1, pitch: 0 },
      audio_setting: { format: "mp3", sample_rate: 32000, bitrate: 128000, channel: 1 },
      language_boost: VOICES[o.voice],
    },
  });
  const hex = r.data?.audio ?? "";
  if (!hex) throw new MediaError("MiniMax returned no audio.");
  return { audio: Buffer.from(hex, "hex"), ms: r.extra_info?.audio_length ?? null };
}

/* --------------------------------------------------------------------- video */

export type VideoStatus = "Preparing" | "Queueing" | "Processing" | "Success" | "Fail";

/** Starts a video task; `firstFrame` (a data URI) makes it image-to-video. Returns the task id. */
export async function startVideo(email: string, o: { prompt: string; duration: 6 | 10; resolution: "768P" | "1080P"; firstFrame?: string }): Promise<string> {
  const r = await call<BaseResp & { task_id?: string }>(email, "/v1/video_generation", {
    timeoutMs: 60_000,
    body: {
      model: "MiniMax-Hailuo-2.3",
      prompt: o.prompt.slice(0, 2000),
      duration: o.duration,
      // 1080P only exists for 6-second videos.
      resolution: o.duration === 10 ? "768P" : o.resolution,
      prompt_optimizer: true,
      ...(o.firstFrame ? { first_frame_image: o.firstFrame } : {}),
    },
  });
  if (!r.task_id) throw new MediaError("MiniMax didn't start the video.");
  return r.task_id;
}

export async function videoStatus(email: string, taskId: string): Promise<{ status: VideoStatus; fileId: string | null }> {
  const r = await call<BaseResp & { status?: VideoStatus; file_id?: string }>(email, `/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`, {
    method: "GET",
    timeoutMs: 30_000,
  });
  return { status: r.status ?? "Processing", fileId: r.file_id ? String(r.file_id) : null };
}

/** The finished video's MP4 bytes. */
export async function downloadVideo(email: string, fileId: string): Promise<Buffer> {
  const r = await call<BaseResp & { file?: { download_url?: string } }>(email, `/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}`, {
    method: "GET",
    timeoutMs: 30_000,
  });
  const url = r.file?.download_url;
  if (!url) throw new MediaError("MiniMax gave no download link for the video.");
  const res = await fetch(url, { signal: AbortSignal.timeout(170_000), cache: "no-store" });
  if (!res.ok) throw new MediaError(`Downloading the video failed (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}
