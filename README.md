# ترجمان — مترجم الفيديو العربي

أداة ويب لترجمة الفيديو أو الصوت إلى العربية: تفريغ الكلام، ترجمة، تصدير ترجمة (SRT / VTT / TXT)، حرق الترجمة داخل الفيديو، ودبلجة صوتية عربية اختيارية.

React + Express + FFmpeg. بتشتغل مع أي API متوافق مع OpenAI، ومفيش اعتماد على أي منصة استضافة معيّنة.

## المميزات

- فيديو أو صوت من **ملف مرفوع** أو **رابط** (YouTube / TikTok العام عبر `yt-dlp`، وروابط http/https مباشرة).
- تفريغ ← ترجمة عربية ← ملفات ترجمة `SRT` و`VTT` و`TXT`.
- **حرق الترجمة** داخل الفيديو (خطوط: DejaVu Sans / Noto Sans Arabic / Liberation Sans).
- **دبلجة صوتية عربية**: كل جملة تتولّد صوتيًا وتتحط عند توقيتها الأصلي، مع ضغط/مدّ الزمن ليناسب الجملة، وخلط الصوت الأصلي بمستوى قابل للضبط.
- ملفات الإخراج بتتمسح بعد 30 دقيقة.

## المتطلبات

- Node.js 22 وpnpm 10
- FFmpeg (للدبلجة وحرق الترجمة واستخراج الصوت)
- `yt-dlp` (لروابط YouTube / TikTok فقط)
- مفتاح API متوافق مع OpenAI

## التشغيل المحلي

```bash
pnpm install
cp .env.example .env      # ثم ضع OPENAI_API_KEY
pnpm dev                  # http://localhost:3000
```

للإنتاج: `pnpm build && pnpm start`. أو بـDocker (الصورة فيها FFmpeg وyt-dlp والخطوط):

```bash
docker build -t tarjamaan .
docker run -p 3000:3000 --env-file .env tarjamaan
```

## متغيرات البيئة

| المتغير | مطلوب | الوصف |
| --- | --- | --- |
| `OPENAI_API_KEY` | نعم | مفتاح الـAPI (تفريغ + ترجمة + TTS) |
| `OPENAI_BASE_URL` | لا | عنوان الـAPI **شامل `/v1`**. الافتراضي `https://api.openai.com/v1` |
| `TRANSCRIPTION_MODEL` | لا | الافتراضي `whisper-1` (لازم يرجّع `verbose_json` بـsegments) |
| `TRANSLATION_MODEL` | لا | الافتراضي `gpt-4o-mini` |
| `PORT` | لا | الافتراضي `3000` |
| `AUDIO_DIARIZATION_URL` / `_API_KEY` | لا | خدمة تمييز المتحدثين (انظر أسفل) |
| `AUDIO_SEPARATION_URL` / `_API_KEY` | لا | خدمة فصل الموسيقى عن الحوار |
| `AUDIO_ALIGNMENT_URL` / `_API_KEY` | لا | خدمة تحسين توقيت الجمل |

نماذج الصوت المتاحة في الواجهة: `tts-1` و`tts-1-hd` و`gpt-4o-mini-tts` (الوحيد اللي بيدعم «أسلوب الأداء»).

## الخدمات الاختيارية للصوت

كلها endpoints خارجية بتحددها بنفسك، ومفيش حاجة منها مضمّنة في الريبو:

- **Diarization** — `POST` multipart بحقل `file`، ويرجّع `{ "segments": [{ "start", "end", "text", "speaker_id" }] }`. بدونها كل الكلام بيتحسب `speaker_1`، فصوت المتحدث الثاني ما بيتفعّلش.
- **Separation** — `POST` multipart بحقل `file`، ويرجّع `background_audio` (base64 أو `data:` URL أو HTTPS URL) أو `instrumental` / `background_url`. بدونها الصوت الأصلي بيتخفض بس وممكن الحوار الأصلي يفضل مسموع تحت الدبلجة.
- **Alignment** — `POST` JSON `{ "segments": [...] }` ويرجّع `{ "segments": [{ "i", "start", "end" }] }`.

## حدود معروفة

- الصوت المستخرج لازم يكون أقل من 25 ميجابايت بعد التحويل لـmp3 (تقريبًا ساعة واحدة) بسبب حد خدمات التفريغ.
- مفيش تسجيل دخول ولا حد للاستخدام: لو هتنشره على الإنترنت حطّه خلف مصادقة أو rate limit، لأن أي زائر هيستهلك رصيد الـAPI.
- الملف المرفوع بيتحمّل كله في الذاكرة ومفيش حد أقصى لحجمه حاليًا.
- مفيش اختبارات تلقائية بعد.
