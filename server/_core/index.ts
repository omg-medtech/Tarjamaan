import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { join } from "path";
import Busboy from "busboy";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { getVideoDownload, processVideo } from "../videoProcessor";
import { serveStatic, setupVite } from "./vite";


type UploadState = {
  bytes: Buffer[];
  mimeType: string;
  fileName: string;
};

async function startServer() {
  const app = express();
  const server = createServer(app);
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ limit: "1mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/manus-routes.json", (_req, res) => res.sendFile(join(process.cwd(), "public/manus-routes.json")));
  app.get("/api/platform/config.js", (_req, res) => {
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript());
  });
  app.get("/api/download-video/:id", (req, res) => {
    const download = getVideoDownload(req.params.id);
    if (!download) return res.status(404).json({ error: "ملف الفيديو انتهت صلاحيته. شغّل المعالجة من جديد." });
    res.download(download.path, download.fileName, { headers: { "Content-Type": "video/mp4" } }, error => {
      if (error && !res.headersSent) res.status(404).json({ error: "تعذر تنزيل الفيديو الناتج." });
    });
  });
  registerOAuthRoutes(app);

  app.post("/api/process-video", async (req, res) => {
    try {
      if (req.is("application/json")) {
        const result = await processVideo({
          url: typeof req.body?.url === "string" ? req.body.url : undefined,
          language: typeof req.body?.language === "string" ? req.body.language : "auto",
          format: typeof req.body?.format === "string" ? req.body.format : "srt",
          burnSubtitles: req.body?.burnSubtitles === true,
          voiceDub: req.body?.voiceDub === true,
          ttsVoice: typeof req.body?.ttsVoice === "string" ? req.body.ttsVoice : undefined,
          speakerVoices: req.body?.speakerVoices && typeof req.body.speakerVoices === "object" ? req.body.speakerVoices : undefined,
          ttsModel: req.body?.ttsModel === "tts-1-hd" ? "tts-1-hd" : "tts-1",
          preserveOriginalAudio: req.body?.preserveOriginalAudio !== false,
          originalAudioVolume: Number(req.body?.originalAudioVolume ?? 0.22),
          voiceStyle: typeof req.body?.voiceStyle === "string" ? req.body.voiceStyle : undefined,
          burnFont: typeof req.body?.burnFont === "string" ? req.body.burnFont : undefined,
          burnFontSize: Number(req.body?.burnFontSize),
          burnFontColor: typeof req.body?.burnFontColor === "string" ? req.body.burnFontColor : undefined,
        });
        return res.json(result);
      }

      if (!req.is("multipart/form-data")) {
        return res.status(400).json({ error: "ابعت رابط أو ملف فيديو بصيغة صحيحة." });
      }

      const fields: Record<string, string> = {};
      let upload: UploadState | null = null;
      const busboy = Busboy({
        headers: req.headers,
        limits: { files: 1, fields: 20 },
      });

      busboy.on("field", (name, value) => {
        fields[name] = value;
      });
      busboy.on("file", (_fieldName, file, info) => {
        const chunks: Buffer[] = [];
        upload = { bytes: chunks, mimeType: info.mimeType || "application/octet-stream", fileName: info.filename || "video" };
        file.on("data", chunk => chunks.push(Buffer.from(chunk)));
      });
      busboy.on("error", error => {
        const message = error instanceof Error ? error.message : "تعذر قراءة الملف المرفوع.";
        if (!res.headersSent) res.status(400).json({ error: message });
      });
      busboy.on("finish", async () => {
        if (res.headersSent) return;
        try {
          const result = await processVideo({
            url: fields.url || undefined,
            upload: upload ? {
              bytes: Buffer.concat(upload.bytes),
              mimeType: upload.mimeType,
              fileName: upload.fileName,
            } : undefined,
            language: fields.language || "auto",
            format: (fields.format as "srt" | "vtt" | "txt") || "srt",
            burnSubtitles: fields.burn === "true",
            voiceDub: fields.voiceDub === "true",
            ttsVoice: fields.ttsVoice,
            speakerVoices: { speaker_1: fields.speakerVoice1 || fields.ttsVoice || "nova", speaker_2: fields.speakerVoice2 || "onyx", speaker_3: fields.speakerVoice3 || "echo", speaker_4: fields.speakerVoice4 || "shimmer" },
            ttsModel: fields.ttsModel === "tts-1-hd" ? "tts-1-hd" : "tts-1",
            preserveOriginalAudio: fields.preserveOriginalAudio !== "false",
            originalAudioVolume: Number(fields.originalAudioVolume || 0.22),
            voiceStyle: fields.voiceStyle || undefined,
            burnFont: fields.burnFont,
            burnFontSize: Number(fields.burnFontSize),
            burnFontColor: fields.burnFontColor,
          });
          res.json(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : "حصل خطأ أثناء معالجة الفيديو.";
          res.status(400).json({ error: message });
        }
      });
      req.pipe(busboy);
    } catch (error) {
      const message = error instanceof Error ? error.message : "حصل خطأ أثناء معالجة الفيديو.";
      if (!res.headersSent) res.status(400).json({ error: message });
    }
  });

  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => console.log(`Server listening on port ${port}`));
}

startServer().catch(error => { console.error(error); process.exit(1); });
