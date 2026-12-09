# Tarjamaan — مترجم الفيديو العربي

React / Express / tRPC / Drizzle starter, adapted from the Sandbox web-db-user template.

- `pnpm dev`: development server; honors `PORT` (default 3000).
- `pnpm build` / `pnpm start`: build and serve `dist/index.js` and `dist/public/`.
- `pnpm db:migrate`: apply checked-in migrations. `pnpm db:push`: generate and apply new schema changes.
- `pnpm check` / `pnpm test`: types and application tests.

Start with the Webdev skill's default-template guide. Platform login, storage, payments and service contracts live in its shared references; read the relevant capability before extending its helper.

`server/_core/publicConfig.ts` exposes only named public runtime values. Private keys stay server-side. The platform serves managed `/manus-storage/` assets; the application does not register a second proxy.

Platform configuration is readable and editable through `webdev.config`. Default settings are initial values, not enforced constraints. The agent may modify the files, commands and configuration or follow the flexible guide for another stack.

## AI Arabic voice dubbing (added)

The video processing screen includes the optional **دبلجة صوتية عربية للفيديو** feature. Recent improvements:

- Speech is synthesized per translated segment and placed at each segment's transcription start timestamp (rather than concatenating all narration into one continuous track).
- Per-speaker voice selections are exposed for speaker 1 and speaker 2; transcript speaker tags (`speaker_id` / `speaker`) are consumed when the transcription provider returns them.
- `tts-1-hd` is selectable for improved audio quality, alongside `tts-1`.
- Original audio is mixed beneath the generated Arabic voice with an adjustable volume to retain ambience/music/SFX. As the source vocal is not stem-separated, original dialogue may remain audible quietly under the dub.
- Result links use `/api/download-video/:id`; output MP4 is kept for 30 minutes and served through Express `res.download`.

**Important service limitations:** real speaker diarization requires the configured transcription gateway to return speaker IDs. If it does not, segments default to `speaker_1`, so the speaker-two voice selection will not be activated automatically. Segment placement follows transcript start timestamps, but the generated sentence duration is not time-stretched to exactly fit each original segment. True background music/SFX isolation from dialogue requires a vocal-separation/stem service, which is not implemented in this code-only update. The API gateway must support `POST /v1/audio/speech` and both `tts-1` and `tts-1-hd` voices (`nova`, `alloy`, `echo`, `fable`, `onyx`, `shimmer`). Runtime API calls and deployment cannot be verified without deployment credentials. FFmpeg is required (installed in the Docker image).


## Advanced AI dubbing pipeline (provider configuration)

The dubbing processor supports pluggable services for accurate multi-speaker and stem processing. Configure these server-side environment variables (never expose API keys in the browser):

- `AUDIO_DIARIZATION_URL` / `AUDIO_DIARIZATION_API_KEY`: optional multipart POST service accepting `file` and returning JSON `{ "segments": [{ "start": 0.0, "end": 1.2, "text": "...", "speaker_id": "speaker_1" }] }`. This response is used as the transcript and supplies speaker labels/timestamps.
- `AUDIO_SEPARATION_URL` / `AUDIO_SEPARATION_API_KEY`: optional multipart POST service accepting `file` and returning JSON with `background_audio` (base64 audio, `data:audio/...` URL, or HTTPS URL) or `instrumental`/`background_url`. This stem should contain music and SFX without original dialogue. The generated Arabic voices are mixed over this stem.
- `AUDIO_ALIGNMENT_URL` / `AUDIO_ALIGNMENT_API_KEY`: optional JSON POST service accepting `{ "segments": [{ "start", "end", "text", "speaker_id" }] }` and returning `{ "segments": [{ "i", "start", "end" }] }` to refine segment timing.

The local FFmpeg stage probes generated speech duration, applies chained `atempo` time stretching, trims/pads each clip to the source segment window, delays it to the timestamp, and mixes it to an AAC track in an MP4. If a separation service is not configured, the fallback lowers and mixes the original audio track; original dialogue may remain audible under the Arabic dub. Speaker differentiation likewise requires either diarization labels from transcription or the configured diarization service.
