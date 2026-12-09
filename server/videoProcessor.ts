import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, readdir, stat, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const REQUEST_TIMEOUT_MS = 120_000;
const SUPPORTED_MIME = /^(video|audio)\/(mp4|webm|quicktime|mpeg|ogg|wav|x-m4a|mp3|m4a)$/i;
const SUPPORTED_FORMATS = new Set(["srt", "vtt", "txt"]);
const SUPPORTED_BURN_FONTS = new Set(["DejaVu Sans", "Noto Sans Arabic", "Liberation Sans"]);

type SourceInput = {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  sourceLabel: string;
};

type TranscriptSegment = {
  id?: number;
  start: number;
  end: number;
  text: string;
  speaker_id?: string;
  speaker?: string;
};

type TranscriptionResponse = {
  text?: string;
  language?: string;
  duration?: number;
  segments?: TranscriptSegment[];
};

type TranslatedSegment = TranscriptSegment & { translatedText: string; speakerId: string };

type VideoDownload = { path: string; fileName: string; expiresAt: number; folder: string };
const videoDownloads = new Map<string, VideoDownload>();

export type ProcessVideoInput = {
  url?: string;
  upload?: { bytes: Uint8Array; mimeType: string; fileName: string };
  language?: string;
  format?: "srt" | "vtt" | "txt";
  burnSubtitles?: boolean;
  voiceDub?: boolean;
  ttsVoice?: string;
  speakerVoices?: Record<string, string>;
  ttsModel?: string;
  preserveOriginalAudio?: boolean;
  originalAudioVolume?: number;
  voiceStyle?: string;
  burnFont?: string;
  burnFontSize?: number;
  burnFontColor?: string;
};

export type ProcessVideoResult = {
  title: string;
  sourceLabel: string;
  detectedLanguage: string;
  duration: number | null;
  segmentCount: number;
  preview: string;
  files: { srt: string; vtt: string; txt: string };
  videoDownloadId?: string;
  videoFileName?: string;
  dubbedDownloadId?: string;
  dubbedFileName?: string;
};

export function getVideoDownload(id: string) {
  const item = videoDownloads.get(id);
  if (!item || item.expiresAt < Date.now()) {
    if (item) {
      videoDownloads.delete(id);
      void rm(item.folder, { recursive: true, force: true });
    }
    return null;
  }
  return item;
}

function env(name: string) {
  return process.env[name] || "";
}

// Any OpenAI-compatible API works (OpenAI, Groq, Azure gateways, local servers).
// OPENAI_BASE_URL must include the version prefix, e.g. https://api.openai.com/v1
function aiConfig(missingMessage: string) {
  const apiKey = env("OPENAI_API_KEY");
  if (!apiKey) throw new Error(missingMessage);
  const baseUrl = (env("OPENAI_BASE_URL") || "https://api.openai.com/v1").replace(/\/$/, "");
  return { baseUrl, apiKey };
}

const OPENAI_AUDIO_LIMIT_BYTES = 25 * 1024 * 1024;
const SUPPORTED_TTS_MODELS = new Set(["tts-1", "tts-1-hd", "gpt-4o-mini-tts"]);
type TtsModel = "tts-1" | "tts-1-hd" | "gpt-4o-mini-tts";

function normalizeTtsModel(model?: string): TtsModel {
  return model && SUPPORTED_TTS_MODELS.has(model) ? (model as TtsModel) : "tts-1";
}

async function requestJson(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const body = await response.text();
    let parsed: unknown = null;
    try {
      parsed = body ? JSON.parse(body) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const message = typeof parsed === "object" && parsed && "error" in parsed
        ? String((parsed as { error?: { message?: string } }).error?.message || "فشل الاتصال بالخدمة")
        : body.slice(0, 240);
      throw new Error(message || `HTTP ${response.status}`);
    }
    return parsed as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

function isAllowedRemoteUrl(rawUrl: string) {
  const parsed = new URL(rawUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error("الرابط لازم يكون http أو https.");
  }
  if (parsed.username || parsed.password) throw new Error("الرابط اللي فيه بيانات دخول غير مسموح.");
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") ||
      hostname === "0.0.0.0" || hostname === "::1" || hostname.startsWith("127.") ||
      hostname.startsWith("10.") || hostname.startsWith("192.168.") || hostname.startsWith("169.254.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname) || hostname.startsWith("fc") || hostname.startsWith("fd")) {
    throw new Error("روابط الشبكات الداخلية غير مسموحة.");
  }
  return parsed;
}

async function findYtDlp(): Promise<string | null> {
  // yt-dlp is installed in the production Docker image.
  return "yt-dlp";
}

async function runYtDlp(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.on("error", error => reject(new Error(`تعذر تشغيل yt-dlp: ${error.message}`)));
    child.on("close", code => code === 0 ? resolve() : reject(new Error(stderr.slice(-500) || `yt-dlp انتهى برمز ${code}`)));
  });
}

function getSocialSource(rawUrl: string): "YouTube" | "TikTok" | null {
  const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  if (hostname === "youtube.com" || hostname === "youtu.be" ||
      hostname === "m.youtube.com" || hostname === "youtube-nocookie.com" ||
      hostname.endsWith(".youtube.com")) return "YouTube";
  if (hostname === "tiktok.com" || hostname.endsWith(".tiktok.com")) return "TikTok";
  return null;
}

async function downloadSocialVideo(rawUrl: string, sourceLabel: "YouTube" | "TikTok"): Promise<SourceInput> {
  const command = await findYtDlp();
  if (!command) throw new Error(`دعم ${sourceLabel} غير مفعّل على الخادم حاليًا. ثبّت yt-dlp.`);
  const folder = await mkdtemp(join(tmpdir(), `tarjamaan-${sourceLabel.toLowerCase()}-`));
  try {
    await runYtDlp(command, [
      "--no-playlist", "--no-warnings", "--quiet", "--no-progress", "--socket-timeout", "30",
      "--merge-output-format", "mp4", "-o", join(folder, "video.%(ext)s"), rawUrl,
    ]);
    const files = await readdir(folder);
    const downloadedName = files.find(file => /\.(mp4|webm|mov|mkv)$/i.test(file));
    if (!downloadedName) throw new Error(`${sourceLabel} لم يرجع ملف فيديو قابلًا للتنزيل.`);
    const downloadedPath = join(folder, downloadedName);
    const bytes = await readFile(downloadedPath);
    return {
      bytes,
      mimeType: downloadedName.endsWith(".webm") ? "video/webm" : "video/mp4",
      fileName: `${sourceLabel.toLowerCase()}-video.mp4`,
      sourceLabel,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : `تعذر تنزيل فيديو ${sourceLabel}.`;
    if (/log in|login|cookies|private video|members-only|age-restricted/i.test(message)) {
      throw new Error(`${sourceLabel} طلب تسجيل الدخول أو الفيديو خاص/مقيّد. جرّب فيديو متاحًا للعامة أو ارفع الملف من جهازك.`);
    }
    throw new Error(message.slice(0, 700));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function isPrivateAddress(address: string) {
  const normalized = address.toLowerCase();
  if (isIP(normalized) === 4) {
    const parts = normalized.split(".").map(Number);
    return parts[0] === 10 || parts[0] === 127 || parts[0] === 0 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) || (parts[0] === 169 && parts[1] === 254);
  }
  return normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd") ||
    normalized.startsWith("fe80:") || normalized.startsWith("::ffff:10.") ||
    normalized.startsWith("::ffff:192.168.") || normalized.startsWith("::ffff:127.");
}

async function assertPublicHost(parsed: URL) {
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isPrivateAddress(hostname)) throw new Error("روابط الشبكات الداخلية غير مسموحة.");
  if (isIP(hostname) === 0) {
    try {
      const records = await lookup(hostname, { all: true });
      if (records.some(record => isPrivateAddress(record.address))) {
        throw new Error("الرابط يشير إلى شبكة داخلية غير مسموحة.");
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("غير مسموحة")) throw error;
      // Let fetch return the user-facing network error for an unresolvable host.
    }
  }
}

function guessExtension(mimeType: string, url: string) {
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.includes("webm")) return ".webm";
  if (lowerMime.includes("quicktime")) return ".mov";
  if (lowerMime.includes("mpeg") || lowerMime.includes("mp3")) return ".mp3";
  if (lowerMime.includes("ogg")) return ".ogg";
  if (lowerMime.includes("wav")) return ".wav";
  if (lowerMime.includes("m4a")) return ".m4a";
  const extension = new URL(url).pathname.match(/\.(mp4|webm|mov|mp3|wav|ogg|m4a)$/i)?.[0];
  return extension || ".mp4";
}

async function downloadRemoteVideo(rawUrl: string): Promise<SourceInput> {
  let parsed = isAllowedRemoteUrl(rawUrl);
  const socialSource = getSocialSource(rawUrl);
  if (socialSource) return downloadSocialVideo(rawUrl, socialSource);
  await assertPublicHost(parsed);
  let response: Response | null = null;
  try {
    for (let redirect = 0; redirect <= 3; redirect += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        response = await fetch(parsed, { redirect: "manual", signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get("location");
      if (!location || redirect === 3) throw new Error("الرابط فيه إعادة توجيه غير آمنة أو طويلة.");
      parsed = isAllowedRemoteUrl(new URL(location, parsed).toString());
      await assertPublicHost(parsed);
    }
    if (!response || !response.ok) throw new Error(`تعذر تنزيل الرابط (HTTP ${response?.status || 0}).`);
    const mimeType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const contentLength = Number(response.headers.get("content-length") || 0);
    const looksLikeMedia = SUPPORTED_MIME.test(mimeType) || /\.(mp4|webm|mov|mp3|wav|ogg|m4a)(?:$|\?)/i.test(rawUrl);
    if (!looksLikeMedia) {
      throw new Error("الرابط لازم يكون رابط ملف فيديو أو صوت مباشر، مش صفحة مشاهدة.");
    }
    if (!response.body) throw new Error("الرابط لم يرجع ملفًا قابلًا للقراءة.");
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(Buffer.from(value));
    }
    const buffer = Buffer.concat(chunks);
    const baseName = decodeURIComponent(parsed.pathname.split("/").pop() || "video").replace(/[^a-zA-Z0-9._-]/g, "_");
    return {
      bytes: buffer,
      mimeType: mimeType || "video/mp4",
      fileName: baseName.includes(".") ? baseName : `${baseName}${guessExtension(mimeType, rawUrl)}`,
      sourceLabel: parsed.hostname,
    };
  } finally {
    response?.body?.cancel().catch(() => undefined);
  }
}

function validateUpload(upload: NonNullable<ProcessVideoInput["upload"]>): SourceInput {
  if (!upload.bytes.byteLength) throw new Error("الملف المرفوع فاضي.");
  const mime = upload.mimeType.toLowerCase();
  const extensionAllowed = /\.(mp4|webm|mov|mp3|wav|ogg|m4a)$/i.test(upload.fileName);
  if (!SUPPORTED_MIME.test(mime) && !(mime === "application/octet-stream" && extensionAllowed)) {
    throw new Error("صيغة الملف غير مدعومة. استخدم MP4 أو WebM أو MOV أو MP3 أو WAV أو M4A.");
  }
  return { ...upload, sourceLabel: upload.fileName };
}

type SeparatedStems = { background: Buffer; dialogue?: Buffer };

async function postMediaService(url: string, source: SourceInput, key = "") {
  const form = new FormData();
  form.append("file", new Blob([source.bytes.buffer as ArrayBuffer], { type: source.mimeType }), source.fileName);
  const headers: Record<string, string> = {};
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(url, { method: "POST", headers, body: form, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const body = await response.text();
  if (!response.ok) throw new Error(`خدمة معالجة الصوت فشلت (HTTP ${response.status}): ${body.slice(0, 300)}`);
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(body) as Record<string, unknown>; }
  catch { throw new Error("خدمة معالجة الصوت رجعت استجابة غير JSON."); }
  return parsed;
}

async function readServiceAudio(value: unknown): Promise<Buffer | undefined> {
  if (typeof value !== "string" || !value) return undefined;
  if (value.startsWith("data:audio/")) return Buffer.from(value.split(",")[1] || "", "base64");
  // URLs must be HTTPS and are fetched only from explicitly configured providers.
  if (/^https:\/\//i.test(value)) {
    const response = await fetch(value, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`تعذر تنزيل مسار الصوت من مزود الفصل (HTTP ${response.status}).`);
    return Buffer.from(await response.arrayBuffer());
  }
  return Buffer.from(value, "base64");
}

async function separateAudio(source: SourceInput): Promise<SeparatedStems | null> {
  const endpoint = env("AUDIO_SEPARATION_URL");
  if (!endpoint) return null;
  const result = await postMediaService(endpoint, source, env("AUDIO_SEPARATION_API_KEY"));
  // Provider contract returns two stems: dialogue/vocals and music+SFX background.
  const background = await readServiceAudio(result.background_audio ?? result.instrumental ?? result.background_url);
  const dialogue = await readServiceAudio(result.dialogue_audio ?? result.vocals_audio ?? result.vocals);
  if (!background?.length) throw new Error("مزود فصل الصوت لم يرجع مسار الخلفية (background_audio).");
  if (!dialogue?.length) throw new Error("مزود فصل الصوت لم يرجع مسار الحوار (dialogue_audio أو vocals_audio).");
  return { background, dialogue };
}

async function diarizeSource(source: SourceInput, language?: string): Promise<TranscriptSegment[] | null> {
  const endpoint = env("AUDIO_DIARIZATION_URL");
  if (!endpoint) return null;
  const result = await postMediaService(endpoint, source, env("AUDIO_DIARIZATION_API_KEY"));
  const rows = Array.isArray(result.segments) ? result.segments as TranscriptSegment[] : [];
  const valid = rows.filter(row => Number.isFinite(row.start) && Number.isFinite(row.end) && row.end > row.start && typeof row.text === "string");
  if (!valid.length) throw new Error("خدمة فصل المتحدثين لم ترجع مقاطع بتوقيت وهوية متحدث صحيحة.");
  return valid.map((row, i) => ({ ...row, speaker_id: String(row.speaker_id ?? row.speaker ?? `speaker_${i + 1}`) }));
}

async function alignTranslatedSegments(segments: TranslatedSegment[]): Promise<TranslatedSegment[]> {
  const endpoint = env("AUDIO_ALIGNMENT_URL");
  if (!endpoint) return segments;
  const key = env("AUDIO_ALIGNMENT_API_KEY");
  const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ segments: segments.map(s => ({ start: s.start, end: s.end, text: s.translatedText, speaker_id: s.speakerId })) }), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const body = await response.text();
  if (!response.ok) throw new Error(`خدمة محاذاة التوقيت فشلت (HTTP ${response.status}): ${body.slice(0, 300)}`);
  const result = JSON.parse(body) as { segments?: Array<{ start?: number; end?: number; i?: number }> };
  if (!Array.isArray(result.segments)) throw new Error("خدمة المحاذاة لم ترجع segments.");
  const byIndex = new Map(result.segments.map((r, i) => [Number(r.i ?? i), r]));
  return segments.map((s, i) => { const r = byIndex.get(i); return r && Number.isFinite(r.start) && Number.isFinite(r.end) && Number(r.end) > Number(r.start) ? { ...s, start: Number(r.start), end: Number(r.end) } : s; });
}

// Speech APIs cap uploads (25 MB for OpenAI), so send a small mono mp3 instead of the whole video.
async function extractAudioForTranscription(source: SourceInput): Promise<SourceInput> {
  const folder = await mkdtemp(join(tmpdir(), "tarjamaan-audio-"));
  try {
    const inputPath = join(folder, "input.bin");
    const outputPath = join(folder, "speech.mp3");
    await writeFile(inputPath, source.bytes);
    await runFfmpeg(
      ["-y", "-i", inputPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", outputPath],
      "تعذر استخراج الصوت من الملف.",
    );
    const bytes = await readFile(outputPath);
    if (bytes.byteLength > OPENAI_AUDIO_LIMIT_BYTES) {
      throw new Error("الصوت أطول من الحد المسموح للتفريغ (25 ميجابايت). قسّم الفيديو لأجزاء أقصر.");
    }
    return { ...source, bytes, mimeType: "audio/mpeg", fileName: "speech.mp3" };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function transcribe(source: SourceInput, language?: string): Promise<TranscriptionResponse> {
  const diarizedSegments = await diarizeSource(source, language);
  if (diarizedSegments) return { segments: diarizedSegments, text: diarizedSegments.map(s => s.text).join(" "), language, duration: Math.max(...diarizedSegments.map(s => s.end)) };
  const { baseUrl, apiKey } = aiConfig("خدمة التفريغ مش مفعّلة: ضبط OPENAI_API_KEY على الخادم.");
  const audio = await extractAudioForTranscription(source);

  const form = new FormData();
  form.append("file", new Blob([audio.bytes.buffer as ArrayBuffer], { type: audio.mimeType }), audio.fileName);
  form.append("model", env("TRANSCRIPTION_MODEL") || "whisper-1");
  form.append("response_format", "verbose_json");
  if (language && language !== "auto") form.append("language", language);

  const result = await requestJson(`${baseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  const segments = Array.isArray(result.segments) ? result.segments as TranscriptSegment[] : [];
  if (!segments.length && !result.text) throw new Error("لم يتم العثور على كلام واضح في الفيديو.");
  return { ...result, segments: segments.map((segment, index) => ({ ...segment, speaker_id: segment.speaker_id || segment.speaker || "speaker_1" })) } as TranscriptionResponse;
}

function extractJsonArray(content: string): Array<{ i: number; text: string }> {
  const cleaned = content.replace(/```json|```/gi, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start < 0 || end < start) throw new Error("الترجمة رجعت بصيغة غير مفهومة.");
  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
  if (!Array.isArray(parsed)) throw new Error("الترجمة رجعت بصيغة غير مفهومة.");
  return parsed.map((item, index) => {
    const row = item as { i?: unknown; text?: unknown };
    return { i: Number(row.i ?? index), text: String(row.text ?? "").trim() };
  });
}

async function translateSegments(segments: TranscriptSegment[]): Promise<TranslatedSegment[]> {
  const { baseUrl, apiKey } = aiConfig("خدمة الترجمة مش مفعّلة: ضبط OPENAI_API_KEY على الخادم.");
  const output: TranslatedSegment[] = [];
  const chunkSize = 35;

  for (let offset = 0; offset < segments.length; offset += chunkSize) {
    const chunk = segments.slice(offset, offset + chunkSize);
    const prompt = [
      "ترجم النصوص التالية إلى العربية المصرية الفصحى المبسطة مع الحفاظ على المعنى والنبرة.",
      "أعد JSON array فقط بدون Markdown، وكل عنصر بالشكل {\"i\": رقم الفهرس، \"text\": \"الترجمة\"}.",
      "لا تدمج العناصر ولا تضف شرحًا.",
      JSON.stringify(chunk.map((segment, index) => ({ i: offset + index, text: segment.text }))),
    ].join("\n");
    const result = await requestJson(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: env("TRANSLATION_MODEL") || "gpt-4o-mini",
        messages: [
          { role: "system", content: "أنت مترجم دقيق. أخرج JSON المطلوب فقط." },
          { role: "user", content: prompt },
        ],
      }),
    });
    const choices = Array.isArray(result.choices) ? result.choices as Array<{ message?: { content?: string } }> : [];
    const content = choices[0]?.message?.content || "";
    const translated = extractJsonArray(content);
    const byIndex = new Map(translated.map(item => [item.i, item.text]));
    chunk.forEach((segment, index) => {
      const globalIndex = offset + index;
      output.push({ ...segment, speakerId: segment.speaker_id || segment.speaker || "speaker_1", translatedText: byIndex.get(globalIndex) || segment.text });
    });
  }
  return output;
}

function timestamp(seconds: number, decimalSeparator = ",") {
  const safe = Math.max(0, seconds || 0);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const millis = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}${decimalSeparator}${String(millis).padStart(3, "0")}`;
}

function buildSrt(segments: TranslatedSegment[]) {
  return segments.map((segment, index) => `${index + 1}\n${timestamp(segment.start)} --> ${timestamp(segment.end)}\n${segment.translatedText}\n`).join("\n");
}

function buildVtt(segments: TranslatedSegment[]) {
  return `WEBVTT\n\n${segments.map(segment => `${timestamp(segment.start, ".")} --> ${timestamp(segment.end, ".")}\n${segment.translatedText}\n`).join("\n")}`;
}

function buildTxt(segments: TranslatedSegment[]) {
  return segments.map(segment => segment.translatedText).join("\n\n");
}

function normalizeBurnSettings(input: ProcessVideoInput) {
  const font = input.burnFont && SUPPORTED_BURN_FONTS.has(input.burnFont) ? input.burnFont : "DejaVu Sans";
  const parsedSize = Number(input.burnFontSize);
  const fontSize = Number.isFinite(parsedSize) ? Math.min(48, Math.max(12, Math.round(parsedSize))) : 20;
  const fontColor = typeof input.burnFontColor === "string" && /^#[0-9a-f]{6}$/i.test(input.burnFontColor)
    ? input.burnFontColor.toUpperCase()
    : "#FFFFFF";
  return { font, fontSize, fontColor };
}

function toAssColor(hexColor: string) {
  const rgb = hexColor.slice(1);
  return `&H00${rgb.slice(4, 6)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}&`;
}

function runFfmpeg(args: string[], failureMessage = "تعذر حرق الترجمة داخل الفيديو.") {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.on("error", error => reject(error));
    child.on("close", code => {
      if (code === 0) return resolve();
      reject(new Error(`${failureMessage} ${stderr.slice(-500)}`));
    });
  });
}

async function burnSubtitles(source: SourceInput, segments: TranslatedSegment[], settings: ReturnType<typeof normalizeBurnSettings>) {
  if (!source.mimeType.toLowerCase().startsWith("video/") && !/\.(mp4|webm|mov)$/i.test(source.fileName)) {
    throw new Error("حرق الترجمة يحتاج ملف فيديو، مش ملف صوت فقط.");
  }
  const folder = await mkdtemp(join(tmpdir(), "tarjamaan-video-"));
  const inputPath = join(folder, `source${source.fileName.match(/\.(mp4|webm|mov)$/i)?.[0] || ".mp4"}`);
  const subtitlePath = join(folder, "arabic.srt");
  const outputPath = join(folder, "arabic-subtitled.mp4");
  await writeFile(inputPath, source.bytes);
  await writeFile(subtitlePath, buildSrt(segments), "utf8");
  const subtitleFilter = `subtitles=${subtitlePath}:force_style=FontName=${settings.font}\\,FontSize=${settings.fontSize}\\,PrimaryColour=${toAssColor(settings.fontColor)}\\,Outline=1\\,Shadow=1\\,Alignment=2\\,MarginV=24`;
  try {
    await runFfmpeg([
      "-y", "-i", inputPath, "-vf", subtitleFilter,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-c:a", "aac", "-movflags", "+faststart", outputPath,
    ]);
    const outputStat = await stat(outputPath);
    if (outputStat.size > 250 * 1024 * 1024) throw new Error("الفيديو الناتج أكبر من 250 ميجابايت.");
    const id = randomUUID();
    const fileName = `${source.fileName.replace(/\.[^.]+$/, "") || "video"}-arabic.mp4`;
    videoDownloads.set(id, { path: outputPath, fileName, folder, expiresAt: Date.now() + 30 * 60 * 1000 });
    const cleanup = setTimeout(() => {
      const item = videoDownloads.get(id);
      if (item) {
        videoDownloads.delete(id);
        void rm(item.folder, { recursive: true, force: true });
      }
    }, 30 * 60 * 1000);
    cleanup.unref();
    return { id, fileName };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}


const SUPPORTED_TTS_VOICES = new Set(["alloy", "echo", "fable", "onyx", "nova", "shimmer"]);

async function synthesizeSpeech(text: string, voice: string, model: TtsModel = "tts-1", voiceStyle = ""): Promise<Buffer> {
  const { baseUrl, apiKey } = aiConfig("خدمة الدبلجة الصوتية مش مفعّلة: ضبط OPENAI_API_KEY على الخادم.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/audio/speech`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, voice, input: text, response_format: "mp3", ...(voiceStyle && model === "gpt-4o-mini-tts" ? { instructions: voiceStyle } : {}) }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const message = (await response.text()).slice(0, 240);
      throw new Error(message || `فشل توليد الصوت (HTTP ${response.status}).`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) throw new Error("خدمة الدبلجة رجعت ملف صوت فارغ.");
    return bytes;
  } finally { clearTimeout(timer); }
}

function atempoChain(ratio: number) {
  // FFmpeg atempo is safest in the 0.5–2.0 range; chain filters for wider ratios.
  let remaining = Math.max(0.125, Math.min(8, ratio));
  const stages: number[] = [];
  while (remaining > 2) { stages.push(2); remaining /= 2; }
  while (remaining < 0.5) { stages.push(0.5); remaining /= 0.5; }
  stages.push(remaining);
  return stages.map(value => `atempo=${value.toFixed(4)}`).join(',');
}

async function probeDuration(path: string): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", chunk => { out += chunk.toString(); });
    child.stderr.on("data", chunk => { err += chunk.toString(); });
    child.on("error", reject);
    child.on("close", code => { const duration = Number(out.trim()); if (code === 0 && Number.isFinite(duration) && duration > 0) resolve(duration); else reject(new Error(`تعذر قياس مدة ملف الصوت: ${err.slice(-200)}`)); });
  });
}

async function createVoiceDub(
  source: SourceInput,
  segments: TranslatedSegment[],
  duration: number | null,
  voiceName?: string,
  speakerVoices: Record<string, string> = {},
  ttsModel: string | undefined,
  preserveOriginalAudio = true,
  originalAudioVolume = 0.22,
  voiceStyle = "",
  separatedBackground?: Buffer,
) {
  if (!source.mimeType.toLowerCase().startsWith("video/") && !/\.(mp4|webm|mov)$/i.test(source.fileName)) {
    throw new Error("الدبلجة على الفيديو تحتاج ملف فيديو، مش ملف صوت فقط.");
  }
  const validVoice = (name?: string) => name && SUPPORTED_TTS_VOICES.has(name) ? name : "nova";
  const fallbackVoice = validVoice(voiceName);
  const text = segments.map(segment => segment.translatedText.trim()).filter(Boolean).join("\n");
  if (!text) throw new Error("مفيش نص مترجم لتوليد الدبلجة.");
  const folder = await mkdtemp(join(tmpdir(), "tarjamaan-dub-"));
  const inputPath = join(folder, `source${source.fileName.match(/\.(mp4|webm|mov)$/i)?.[0] || ".mp4"}`);
  const outputPath = join(folder, "arabic-dubbed.mp4");
  await writeFile(inputPath, source.bytes);
  try {
    // Use the already separated music/SFX stem when configured.
    const backgroundPath = separatedBackground ? join(folder, "background-stem.wav") : null;
    if (separatedBackground && backgroundPath) await writeFile(backgroundPath, separatedBackground);
    // Generate one voice clip per diarized segment, mapped by speaker ID.
    const partPaths: string[] = [];
    const usableSegments = segments.filter(segment => segment.translatedText.trim() && Number.isFinite(segment.start));
    for (let i = 0; i < usableSegments.length; i++) {
      const segment = usableSegments[i];
      const speaker = segment.speakerId || "speaker_1";
      const voice = validVoice(speakerVoices[speaker] || (speaker === "speaker_2" ? "onyx" : fallbackVoice));
      const partPath = join(folder, `voice-${String(i).padStart(4, "0")}.mp3`);
      await writeFile(partPath, await synthesizeSpeech(segment.translatedText.trim(), voice, normalizeTtsModel(ttsModel), voiceStyle));
      partPaths.push(partPath);
    }
    if (!partPaths.length) throw new Error("لا توجد مقاطع صوتية صالحة للدبلجة.");

    // Probe each generated clip and time-stretch it to fit the original segment window.
    const filters: string[] = [];
    const mixInputs: string[] = [];
    const ffmpegArgs = ["-y", "-i", inputPath];
    if (backgroundPath) ffmpegArgs.push("-i", backgroundPath);
    for (let i = 0; i < partPaths.length; i++) ffmpegArgs.push("-i", partPaths[i]);
    for (let i = 0; i < partPaths.length; i++) {
      const segment = usableSegments[i];
      const inputIndex = i + (backgroundPath ? 2 : 1);
      const targetDuration = Math.max(0.15, segment.end - segment.start);
      const sourceDuration = await probeDuration(partPaths[i]);
      const speedFilter = atempoChain(sourceDuration / targetDuration);
      const delayMs = Math.max(0, Math.round(segment.start * 1000));
      filters.push(`[${inputIndex}:a]${speedFilter},apad,atrim=duration=${targetDuration.toFixed(3)},adelay=${delayMs}|${delayMs},volume=1.0[v${i}]`);
      mixInputs.push(`[v${i}]`);
    }
    if (backgroundPath) {
      const requestedVolume = Number(originalAudioVolume);
      const volume = Math.min(1, Math.max(0, Number.isFinite(requestedVolume) ? requestedVolume : 0.22));
      filters.push(`[1:a]volume=${volume}[background]`);
      mixInputs.unshift("[background]");
    } else if (preserveOriginalAudio) {
      // Without source-separation configured, this retains the original track at low volume;
      // it can contain original dialogue and is intentionally surfaced as a degraded fallback.
      const requestedVolume = Number(originalAudioVolume);
      const volume = Math.min(0.5, Math.max(0, Number.isFinite(requestedVolume) ? requestedVolume : 0.12));
      filters.push(`[0:a]volume=${volume}[original]`);
      mixInputs.unshift("[original]");
    }
    filters.push(`${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=0,alimiter=limit=0.95[mixed]`);
    ffmpegArgs.push("-filter_complex", filters.join(";"), "-map", "0:v:0", "-map", "[mixed]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k");
    const clipDuration = Number.isFinite(duration) && duration && duration > 0 ? duration : null;
    if (clipDuration) ffmpegArgs.push("-t", String(clipDuration));
    ffmpegArgs.push("-movflags", "+faststart", outputPath);
    await runFfmpeg(ffmpegArgs);
    const outputStat = await stat(outputPath);
    if (outputStat.size > 250 * 1024 * 1024) throw new Error("الفيديو المدبلج أكبر من 250 ميجابايت.");
    const id = randomUUID();
    const fileName = `${source.fileName.replace(/\.[^.]+$/, "") || "video"}-arabic-dub.mp4`;
    videoDownloads.set(id, { path: outputPath, fileName, folder, expiresAt: Date.now() + 30 * 60 * 1000 });
    const cleanup = setTimeout(() => {
      const item = videoDownloads.get(id);
      if (item) { videoDownloads.delete(id); void rm(item.folder, { recursive: true, force: true }); }
    }, 30 * 60 * 1000);
    cleanup.unref();
    return { id, fileName };
  } catch (error) { await rm(folder, { recursive: true, force: true }); throw error; }
}

export async function processVideo(input: ProcessVideoInput): Promise<ProcessVideoResult> {
  if (input.format && !SUPPORTED_FORMATS.has(input.format)) throw new Error("صيغة الترجمة لازم تكون SRT أو VTT أو TXT.");
  const source = input.upload ? validateUpload(input.upload) : input.url ? await downloadRemoteVideo(input.url) : null;
  if (!source) throw new Error("أدخل رابط فيديو أو ارفع ملفًا أولًا.");
  const separatedStems = input.voiceDub && input.preserveOriginalAudio ? await separateAudio(source) : null;
  const transcriptionSource: SourceInput = separatedStems?.dialogue ? { bytes: separatedStems.dialogue, mimeType: "audio/wav", fileName: "dialogue-stem.wav", sourceLabel: source.sourceLabel } : source;
  const transcript = await transcribe(transcriptionSource, input.language);
  const rawSegments = transcript.segments?.length
    ? transcript.segments
    : [{ start: 0, end: transcript.duration || 1, text: transcript.text || "" }];
  const translated = await alignTranslatedSegments(await translateSegments(rawSegments));
  const title = source.fileName.replace(/\.[^.]+$/, "") || "ترجمة الفيديو";
  const burned = input.burnSubtitles ? await burnSubtitles(source, translated, normalizeBurnSettings(input)) : null;
  const dubbed = input.voiceDub ? await createVoiceDub(source, translated, transcript.duration ?? null, input.ttsVoice, input.speakerVoices, input.ttsModel, input.preserveOriginalAudio, input.originalAudioVolume, input.voiceStyle, separatedStems?.background) : null;
  return {
    title,
    sourceLabel: source.sourceLabel,
    detectedLanguage: transcript.language || input.language || "تلقائي",
    duration: transcript.duration ?? null,
    segmentCount: translated.length,
    preview: translated.slice(0, 3).map(segment => segment.translatedText).join(" "),
    files: { srt: buildSrt(translated), vtt: buildVtt(translated), txt: buildTxt(translated) },
    ...(burned ? { videoDownloadId: burned.id, videoFileName: burned.fileName } : {}),
    ...(dubbed ? { dubbedDownloadId: dubbed.id, dubbedFileName: dubbed.fileName } : {}),
  };
}
