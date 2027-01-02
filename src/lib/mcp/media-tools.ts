// Media the assistant can create with MiniMax: images, speech and short videos. Results are saved
// to the user's Drive (Asistente/Creado) and come back with a card (```zui {"type":"media"}) the
// Assistant chat plays inline. Reference images (a photo the user attached, a Drive image) are read
// from Drive and sent as data URIs. Each call spends the MiniMax key's balance, so they are write
// tools (the user confirms).
import { driveFile, saveAssistantFile } from "../assistant/files";
import { ASPECT_RATIOS, downloadVideo, generateImages, generateSpeech, MediaError, startVideo, videoStatus, VOICES, type VoiceId } from "../assistant/minimax-media";
import { fetchBlob, type DriveNode } from "../drive";
import { id, int, str, ToolError, type Args } from "./args";
import { I, S, type Tool } from "./kit";

const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
const POLL_MS = 10_000;
/** Inside the tool timeout (180 s): longer videos are picked up with media_video_status. */
const WAIT_MS = 150_000;

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");

type Item = { kind: "image" | "audio" | "video"; id: string; name: string };
const card = (items: Item[]) => "```zui\n" + JSON.stringify({ type: "media", items }) + "\n```";
const view = (n: DriveNode) => ({ id: n.id, name: n.name, size: n.size });
const INSTRUCTIONS = "Put `card` in your answer exactly as given: it shows the result in the chat. The files are saved in Drive → Asistente → Creado.";

/** A Drive image as a data URI, for MiniMax references (JPG/PNG/WebP, up to 10 MB). */
async function imageDataUri(args: Args, key: string): Promise<string | undefined> {
  const fileId = id(args, key);
  if (!fileId) return undefined;
  const node = await driveFile(fileId);
  if (!node) throw new ToolError(`"${key}": no such file in Drive`);
  const type = node.type || "";
  if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new ToolError(`"${key}" must be a JPG, PNG or WebP image (it is ${type || "unknown"})`);
  if (node.size > MAX_REFERENCE_BYTES) throw new ToolError(`"${key}" is larger than 10 MB`);
  const res = await fetchBlob(node);
  if (!res.ok) throw new ToolError(`Could not read "${node.name}" (HTTP ${res.status})`);
  return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
}

const toArrayBuffer = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** Runs a MiniMax call; its refusals become tool errors the assistant can explain. */
async function media<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof MediaError) throw new ToolError(e.message);
    if (e instanceof Error && e.name === "TimeoutError") throw new ToolError("MiniMax took too long to answer; try again.");
    throw e;
  }
}

async function saveVideo(email: string, fileId: string, prompt: string) {
  const bytes = await media(() => downloadVideo(email, fileId));
  const node = await saveAssistantFile("Creado", `video-${stamp()}.mp4`, toArrayBuffer(bytes), "video/mp4");
  return { done: true, file: view(node), prompt, card: card([{ kind: "video", id: node.id, name: node.name }]), instructions: INSTRUCTIONS };
}

export const MEDIA_TOOLS: Tool[] = [
  {
    name: "media_generate_image",
    write: true,
    description:
      "Creates images from a text description with MiniMax (image-01) and saves them to Drive (Asistente/Creado). Optional `referenceFileId`: a Drive image of a person or character to keep in the result (e.g. a photo the user attached: the id in its \"📎 name (drive:<id>)\" line). Write the prompt in English or the user's language, concrete about subject, style, light and framing.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: S("What to draw (up to 1500 characters)."),
        aspectRatio: { type: "string", enum: [...ASPECT_RATIOS], description: 'Shape (default "1:1"; "16:9" wide, "9:16" vertical).' },
        count: I("How many images (1-4).", 1, 4, 1),
        referenceFileId: S("Drive id of a JPG/PNG/WebP image of a person/character to keep (optional)."),
      },
      required: ["prompt"],
    },
    async run(args, ctx) {
      const prompt = str(args, "prompt", { required: true, max: 1500 }).trim();
      const ratio = (str(args, "aspectRatio", { max: 8 }) ?? "1:1") as (typeof ASPECT_RATIOS)[number];
      if (!(ASPECT_RATIOS as readonly string[]).includes(ratio)) throw new ToolError(`"aspectRatio" must be one of ${ASPECT_RATIOS.join(", ")}`);
      const n = int(args, "count", { min: 1, max: 4, def: 1 });
      const reference = await imageDataUri(args, "referenceFileId");
      const images = await media(() => generateImages(ctx.session.email, { prompt, aspectRatio: ratio, n, reference }));
      const base = `imagen-${stamp()}`;
      const nodes = [];
      for (const [i, bytes] of images.entries()) {
        nodes.push(await saveAssistantFile("Creado", images.length > 1 ? `${base}-${i + 1}.jpg` : `${base}.jpg`, toArrayBuffer(bytes), "image/jpeg"));
      }
      return { files: nodes.map(view), card: card(nodes.map((nd) => ({ kind: "image", id: nd.id, name: nd.name }))), instructions: INSTRUCTIONS };
    },
  },
  {
    name: "media_generate_speech",
    write: true,
    description:
      "Reads a text aloud with a MiniMax voice (speech-2.8-hd) and saves it as an MP3 in Drive (Asistente/Creado). Voices: Spanish_SereneWoman, Spanish_ConfidentWoman, Spanish_Narrator, Spanish_ThoughtfulMan, Spanish_CaptivatingStoryteller, English_Graceful_Lady, English_expressive_narrator, English_Persuasive_Man, English_radiant_girl. A pause of 1.5 s is written <#1.5#>.",
    inputSchema: {
      type: "object",
      properties: {
        text: S("What to say (up to 9000 characters)."),
        voice: { type: "string", enum: Object.keys(VOICES), description: "Voice (default Spanish_SereneWoman)." },
        speed: { type: "number", minimum: 0.5, maximum: 2, description: "Speed, 0.5-2 (default 1)." },
      },
      required: ["text"],
    },
    async run(args, ctx) {
      const text = str(args, "text", { required: true, max: 9000 }).trim();
      const voice = (str(args, "voice", { max: 60 }) ?? "Spanish_SereneWoman") as VoiceId;
      if (!(voice in VOICES)) throw new ToolError(`"voice" must be one of ${Object.keys(VOICES).join(", ")}`);
      const rawSpeed = typeof args.speed === "number" ? args.speed : 1;
      const speed = Math.min(2, Math.max(0.5, rawSpeed));
      const { audio, ms } = await media(() => generateSpeech(ctx.session.email, { text, voice, speed }));
      const node = await saveAssistantFile("Creado", `voz-${stamp()}.mp3`, toArrayBuffer(audio), "audio/mpeg");
      return {
        file: view(node),
        seconds: ms ? Math.round(ms / 100) / 10 : undefined,
        card: card([{ kind: "audio", id: node.id, name: node.name }]),
        instructions: INSTRUCTIONS,
      };
    },
  },
  {
    name: "media_generate_video",
    write: true,
    description:
      "Creates a short video (6 or 10 s) with MiniMax Hailuo from a description, optionally animating a Drive image as the first frame (`firstFrameFileId`, e.g. an attached photo or an image you just made). It usually takes a few minutes: it waits up to ~2.5 minutes; if not done yet it returns a taskId, tell the user it's being made and call media_video_status with it later. Saved to Drive (Asistente/Creado). Camera moves can go in brackets, e.g. [Pan left], [Zoom in].",
    inputSchema: {
      type: "object",
      properties: {
        prompt: S("What happens in the video (up to 2000 characters)."),
        duration: { type: "integer", enum: [6, 10], description: "Seconds (default 6)." },
        resolution: { type: "string", enum: ["768P", "1080P"], description: 'Default "768P"; 1080P only for 6-second videos.' },
        firstFrameFileId: S("Drive id of a JPG/PNG/WebP image to start from (optional)."),
      },
      required: ["prompt"],
    },
    async run(args, ctx) {
      const prompt = str(args, "prompt", { required: true, max: 2000 }).trim();
      const duration = args.duration === 10 ? 10 : 6;
      const resolution = str(args, "resolution", { max: 6 }) === "1080P" ? "1080P" : "768P";
      const firstFrame = await imageDataUri(args, "firstFrameFileId");
      const email = ctx.session.email;
      const taskId = await media(() => startVideo(email, { prompt, duration, resolution, firstFrame }));
      const until = Date.now() + WAIT_MS;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const s = await media(() => videoStatus(email, taskId));
        if (s.status === "Fail") throw new ToolError("MiniMax couldn't make the video. Try another description.");
        if (s.status === "Success" && s.fileId) return saveVideo(email, s.fileId, prompt);
      }
      return { done: false, taskId, next: "Still being made. Tell the user, and call media_video_status with this taskId in a minute or two." };
    },
  },
  {
    name: "media_video_status",
    write: true,
    description: "Checks a video started with media_generate_video; when it's ready, saves it to Drive and returns its card.",
    inputSchema: { type: "object", properties: { taskId: S("The taskId media_generate_video returned.") }, required: ["taskId"] },
    async run(args, ctx) {
      const taskId = str(args, "taskId", { required: true, max: 100 }).trim();
      if (!/^[\w-]{1,100}$/.test(taskId)) throw new ToolError('"taskId" is not valid');
      const s = await media(() => videoStatus(ctx.session.email, taskId));
      if (s.status === "Fail") throw new ToolError("MiniMax couldn't make the video.");
      if (s.status === "Success" && s.fileId) return saveVideo(ctx.session.email, s.fileId, "");
      return { done: false, taskId, status: s.status };
    },
  },
];
