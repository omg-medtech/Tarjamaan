import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDownToLine,
  Check,
  ChevronLeft,
  Clock3,
  FileAudio,
  FileText,
  Film,
  FolderOpen,
  History,
  Link2,
  Loader2,
  LockKeyhole,
  Play,
  RotateCcw,
  Sparkles,
  UploadCloud,
  WandSparkles,
  X,
} from "lucide-react";

type InputMode = "url" | "file";
type Format = "srt" | "vtt" | "txt";
type Stage = "waiting" | "download" | "transcribe" | "translate" | "ready";

type ProcessResult = {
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

type HistoryItem = {
  id: string;
  title: string;
  source: string;
  format: Format;
  status: "done" | "failed";
  createdAt: string;
  segmentCount?: number;
};

const stageLabels: Record<Stage, string> = {
  waiting: "في الانتظار",
  download: "تنزيل الفيديو",
  transcribe: "استخراج الكلام",
  translate: "الترجمة للعربية",
  ready: "الملفات جاهزة",
};

const stageOrder: Stage[] = ["waiting", "download", "transcribe", "translate", "ready"];
const formatLabels: Record<Format, string> = { srt: "SRT", vtt: "VTT", txt: "TXT" };
const burnFonts = [
  { value: "DejaVu Sans", label: "DejaVu Sans — واضح" },
  { value: "Noto Sans Arabic", label: "Noto Sans Arabic — عربي" },
  { value: "Liberation Sans", label: "Liberation Sans — بسيط" },
];

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} كيلوبايت`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} ميجابايت`;
}

function getInitialHistory(): HistoryItem[] {
  try {
    const saved = localStorage.getItem("tarjamaan-history");
    return saved ? JSON.parse(saved) : [];
  } catch {
    return [];
  }
}

function getRelativeDate(date: string) {
  const diff = Date.now() - new Date(date).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "دلوقتي";
  if (minutes < 60) return `من ${minutes} د`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `من ${hours} س`;
  return new Intl.DateTimeFormat("ar-EG", { day: "numeric", month: "short" }).format(new Date(date));
}

export default function Home() {
  const [mode, setMode] = useState<InputMode>("url");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [language, setLanguage] = useState("auto");
  const [format, setFormat] = useState<Format>("srt");
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [voiceDub, setVoiceDub] = useState(false);
  const [ttsVoice, setTtsVoice] = useState("nova");
  const [speakerVoice1, setSpeakerVoice1] = useState("nova");
  const [speakerVoice2, setSpeakerVoice2] = useState("onyx");
  const [speakerVoice3, setSpeakerVoice3] = useState("echo");
  const [speakerVoice4, setSpeakerVoice4] = useState("shimmer");
  const [ttsModel, setTtsModel] = useState("tts-1-hd");
  const [voiceStyle, setVoiceStyle] = useState("Arabic voiceover, natural conversational delivery, clear articulation, warm expressive tone, moderate pace.");
  const [preserveOriginalAudio, setPreserveOriginalAudio] = useState(true);
  const [originalAudioVolume, setOriginalAudioVolume] = useState(0.22);
  const [burnFont, setBurnFont] = useState("DejaVu Sans");
  const [burnFontSize, setBurnFontSize] = useState(20);
  const [burnFontColor, setBurnFontColor] = useState("#FFFFFF");
  const [stage, setStage] = useState<Stage>("waiting");
  const [processing, setProcessing] = useState(false);
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [error, setError] = useState("");
  const [history, setHistory] = useState<HistoryItem[]>(getInitialHistory);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const stageIndex = stageOrder.indexOf(stage);
  const selectedInputLabel = useMemo(() => file ? `${file.name} · ${formatBytes(file.size)}` : "", [file]);

  useEffect(() => {
    try { localStorage.setItem("tarjamaan-history", JSON.stringify(history)); } catch { /* storage may be unavailable */ }
  }, [history]);

  useEffect(() => {
    if (!processing) return;
    const timer = window.setInterval(() => {
      setStage(current => {
        const index = stageOrder.indexOf(current);
        return stageOrder[Math.min(index + 1, stageOrder.length - 2)];
      });
    }, 1700);
    return () => window.clearInterval(timer);
  }, [processing]);

  const chooseFile = (nextFile: File | undefined) => {
    if (!nextFile) return;
    setFile(nextFile);
    setError("");
  };

  const reset = () => {
    setProcessing(false);
    setStage("waiting");
    setResult(null);
    setError("");
  };

  const handleSubmit = async () => {
    setError("");
    setResult(null);
    if (mode === "url" && !url.trim()) {
      setError("الصق رابط فيديو مباشر الأول.");
      return;
    }
    if (mode === "file" && !file) {
      setError("اختار ملف فيديو من جهازك الأول.");
      return;
    }

    const body = new FormData();
    body.append("language", language);
    body.append("format", format);
    body.append("burn", String(burnSubtitles));
    body.append("voiceDub", String(voiceDub));
    body.append("ttsVoice", ttsVoice);
    body.append("speakerVoice1", speakerVoice1);
    body.append("speakerVoice2", speakerVoice2);
    body.append("speakerVoice3", speakerVoice3);
    body.append("speakerVoice4", speakerVoice4);
    body.append("ttsModel", ttsModel);
    body.append("voiceStyle", voiceStyle);
    body.append("preserveOriginalAudio", String(preserveOriginalAudio));
    body.append("originalAudioVolume", String(originalAudioVolume));
    body.append("burnFont", burnFont);
    body.append("burnFontSize", String(burnFontSize));
    body.append("burnFontColor", burnFontColor);
    if (mode === "url") body.append("url", url.trim());
    if (mode === "file" && file) body.append("video", file, file.name);

    setProcessing(true);
    setStage(mode === "url" ? "download" : "transcribe");
    try {
      const response = await fetch("/api/process-video", { method: "POST", body });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "حصل خطأ أثناء المعالجة.");
      setResult(payload as ProcessResult);
      setStage("ready");
      const item: HistoryItem = {
        id: crypto.randomUUID(),
        title: (payload as ProcessResult).title || file?.name || "فيديو جديد",
        source: (payload as ProcessResult).sourceLabel || (mode === "url" ? new URL(url).hostname : "من الجهاز"),
        format,
        status: "done",
        createdAt: new Date().toISOString(),
        segmentCount: (payload as ProcessResult).segmentCount,
      };
      setHistory(current => [item, ...current].slice(0, 5));
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "حصل خطأ أثناء المعالجة.";
      setError(message);
      setStage("waiting");
      const failedItem: HistoryItem = {
        id: crypto.randomUUID(),
        title: file?.name || "محاولة ترجمة جديدة",
        source: mode === "url" ? (url || "رابط غير مكتمل") : "ملف من الجهاز",
        format,
        status: "failed",
        createdAt: new Date().toISOString(),
      };
      setHistory(current => [failedItem, ...current].slice(0, 5));
    } finally {
      setProcessing(false);
    }
  };

  const downloadFile = (kind: Format) => {
    if (!result) return;
    const mime: Record<Format, string> = { srt: "application/x-subrip", vtt: "text/vtt", txt: "text/plain" };
    const blob = new Blob([result.files[kind]], { type: `${mime[kind]};charset=utf-8` });
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(blob);
    anchor.download = `${result.title || "ترجمة"}.${kind}`;
    anchor.click();
    URL.revokeObjectURL(anchor.href);
  };

  return (
    <div className="app-shell" dir="rtl">
      <header className="topbar">
        <div className="brand" aria-label="ترجمان">
          <div className="brand-mark"><span /><span /><span /></div>
          <div><strong>ترجمان</strong><small>مترجم الفيديو العربي</small></div>
        </div>
        <div className="topbar-meta"><span className="online-dot" /> معالجة آمنة داخل الجلسة</div>
      </header>

      <main className="workspace">
        <section className="hero-row">
          <div className="hero-copy">
            <div className="eyebrow"><Sparkles size={14} /> تحويل الصوت إلى معنى</div>
            <h1>خلّي أي فيديو<br /><span>يتكلم عربي.</span></h1>
            <p>الصق رابط YouTube أو TikTok أو رابط فيديو مباشر، أو ارفع ملفك؛ ونطلع لك ترجمة عربية متزامنة جاهزة للتنزيل.</p>
            <div className="hero-notes">
              <span><Check size={14} /> توقيت دقيق</span>
              <span><Check size={14} /> SRT · VTT · TXT</span>
              <span><LockKeyhole size={14} /> ملفاتك مؤقتة</span>
            </div>
          </div>
          <div className="hero-orbit" aria-hidden="true">
            <div className="orbit-ring ring-one" /><div className="orbit-ring ring-two" />
            <div className="hero-signal"><WandSparkles size={28} /><span>عربي</span></div>
            <div className="orbit-chip chip-one">00:14</div><div className="orbit-chip chip-two">A → ع</div>
          </div>
        </section>

        <section className="content-grid">
          <div className="main-column">
            <div className="panel converter-panel">
              <div className="panel-heading">
                <div><span className="section-kicker">01 / المصدر</span><h2>منين نبدأ؟</h2></div>
                <span className="privacy-chip"><LockKeyhole size={13} /> خاص بيك</span>
              </div>

              <div className="mode-tabs" role="tablist" aria-label="مصدر الفيديو">
                <button className={mode === "url" ? "active" : ""} onClick={() => { setMode("url"); setError(""); }}><Link2 size={16} /> رابط فيديو</button>
                <button className={mode === "file" ? "active" : ""} onClick={() => { setMode("file"); setError(""); }}><UploadCloud size={16} /> رفع ملف</button>
              </div>

              {mode === "url" ? (
                <div className="input-wrap">
                  <Link2 size={19} />
                  <input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://youtube.com/watch?v=... أو https://tiktok.com/..." dir="ltr" aria-label="رابط الفيديو" />
                  {url && <button className="clear-input" onClick={() => setUrl("")} aria-label="مسح الرابط"><X size={16} /></button>}
                </div>
              ) : (
                <button className={`dropzone ${file ? "has-file" : ""}`} onClick={() => fileInputRef.current?.click()} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); chooseFile(event.dataTransfer.files?.[0]); }}>
                  <input ref={fileInputRef} type="file" accept="video/*,audio/*,.mp4,.webm,.mov,.mp3,.wav,.m4a" hidden onChange={event => chooseFile(event.target.files?.[0])} />
                  {file ? <><div className="file-icon"><Film size={21} /></div><span className="drop-title">{file.name}</span><span className="drop-subtitle">{formatBytes(file.size)} · اضغط لتغيير الملف</span></> : <><div className="upload-icon"><UploadCloud size={24} /></div><span className="drop-title">اسحب الملف هنا أو اختاره من الجهاز</span><span className="drop-subtitle">MP4، WebM، MOV، MP3 · ارفع الفيديو بالحجم المتاح على الخادم</span></>}
                </button>
              )}
              <p className="helper-text"><AlertCircle size={14} /> للروابط: استخدم رابط YouTube أو TikTok عام، أو رابط ملف مباشر تملك حق تنزيله.</p>

              <div className="settings-row">
                <label><span>لغة الفيديو الأصلية</span><select value={language} onChange={event => setLanguage(event.target.value)}><option value="auto">اكتشاف تلقائي</option><option value="en">English — إنجليزي</option><option value="fr">Français — فرنسي</option><option value="es">Español — إسباني</option><option value="de">Deutsch — ألماني</option><option value="tr">Türkçe — تركي</option><option value="zh">中文 — صيني</option></select></label>
                <label><span>صيغة الترجمة</span><select value={format} onChange={event => setFormat(event.target.value as Format)}><option value="srt">SRT — الأكثر استخدامًا</option><option value="vtt">VTT — للويب</option><option value="txt">TXT — نص عادي</option></select></label>
              </div>
              <label className="burn-option"><input type="checkbox" checked={burnSubtitles} onChange={event => setBurnSubtitles(event.target.checked)} /><span className="custom-check"><Check size={13} /></span><span><strong>حرق الترجمة داخل الفيديو</strong><small>يطلع نسخة MP4 جديدة بالترجمة ثابتة داخل الصورة، مع الحفاظ على الملف الأصلي.</small></span><span className="burn-tag">FFmpeg</span></label>
              <label className="burn-option"><input type="checkbox" checked={voiceDub} onChange={event => setVoiceDub(event.target.checked)} /><span className="custom-check"><Check size={13} /></span><span><strong>دبلجة صوتية عربية للفيديو</strong><small>توليد صوت عربي آلي بالنص المترجم واستبدال الصوت الأصلي في نسخة MP4. الدبلجة تحتاج تفعيل خدمة تحويل النص إلى كلام على الخادم.</small></span><span className="burn-tag">AI Voice</span></label>
              {voiceDub && <div className="burn-controls">
                <label><span>صوت المتحدث الأول</span><select value={speakerVoice1} onChange={event => {setSpeakerVoice1(event.target.value); setTtsVoice(event.target.value);}}><option value="nova">Nova — أنثوي</option><option value="alloy">Alloy — محايد</option><option value="echo">Echo — رجالي</option><option value="fable">Fable — سردي</option><option value="onyx">Onyx — رجالي عميق</option><option value="shimmer">Shimmer — أنثوي</option></select></label>
                <label><span>صوت المتحدث الثاني</span><select value={speakerVoice2} onChange={event => setSpeakerVoice2(event.target.value)}><option value="nova">Nova — أنثوي</option><option value="alloy">Alloy — محايد</option><option value="echo">Echo — رجالي</option><option value="fable">Fable — سردي</option><option value="onyx">Onyx — رجالي عميق</option><option value="shimmer">Shimmer — أنثوي</option></select></label>
                <label><span>صوت المتحدث الثالث</span><select value={speakerVoice3} onChange={event => setSpeakerVoice3(event.target.value)}><option value="nova">Nova — أنثوي</option><option value="alloy">Alloy — محايد</option><option value="echo">Echo — رجالي</option><option value="fable">Fable — سردي</option><option value="onyx">Onyx — رجالي عميق</option><option value="shimmer">Shimmer — أنثوي</option></select></label>
                <label><span>صوت المتحدث الرابع</span><select value={speakerVoice4} onChange={event => setSpeakerVoice4(event.target.value)}><option value="nova">Nova — أنثوي</option><option value="alloy">Alloy — محايد</option><option value="echo">Echo — رجالي</option><option value="fable">Fable — سردي</option><option value="onyx">Onyx — رجالي عميق</option><option value="shimmer">Shimmer — أنثوي</option></select></label>
                <label><span>جودة الأداء الصوتي</span><select value={ttsModel} onChange={event => setTtsModel(event.target.value)}><option value="tts-1-hd">HD — جودة أعلى</option><option value="tts-1">Standard — أسرع</option><option value="gpt-4o-mini-tts">GPT-4o mini TTS — يدعم أسلوب الأداء</option></select></label>
                <label><span>أسلوب الأداء والتعبير (مع GPT-4o mini TTS فقط)</span><select value={voiceStyle} onChange={event => setVoiceStyle(event.target.value)}><option value="Arabic voiceover, natural conversational delivery, clear articulation, warm expressive tone, moderate pace.">طبيعي وواضح</option><option value="Arabic voiceover, enthusiastic and energetic, expressive emphasis, lively pace, clear articulation.">حماسي ونشيط</option><option value="Arabic voiceover, calm reassuring tone, measured pace, soft emphasis, clear articulation.">هادئ ومطمئن</option><option value="Arabic voiceover, documentary narration, confident and engaging, deliberate emphasis, clear articulation.">وثائقي واثق</option></select></label>
                <label className="burn-option"><input type="checkbox" checked={preserveOriginalAudio} onChange={event => setPreserveOriginalAudio(event.target.checked)} /><span className="custom-check"><Check size={13} /></span><span><strong>الاحتفاظ بالموسيقى والمؤثرات الأصلية</strong><small>عند تفعيل مزود فصل المسارات يتم إبقاء الموسيقى والمؤثرات دون الحوار؛ وإلا يُمزج المسار الأصلي بخفض مستوى الصوت.</small></span></label>
                {preserveOriginalAudio && <label><span>مستوى صوت الخلفية الأصلية: {Math.round(originalAudioVolume*100)}%</span><input type="range" min="0" max="0.5" step="0.01" value={originalAudioVolume} onChange={event => setOriginalAudioVolume(Number(event.target.value))}/></label>}
                <div className="burn-preview">التوقيت يضبط تلقائيًا بتمديد/ضغط كل مقطع. فصل المتحدثين وفصل الحوار عن الموسيقى يحتاجان تهيئة خدمات المزود على الخادم (AUDIO_DIARIZATION_URL وAUDIO_SEPARATION_URL).</div>
              </div>}
              {burnSubtitles && <div className="burn-controls"><label><span>الخط</span><select value={burnFont} onChange={event => setBurnFont(event.target.value)}>{burnFonts.map(font => <option key={font.value} value={font.value}>{font.label}</option>)}</select></label><label><span>الحجم <output>{burnFontSize}px</output></span><input className="font-size-range" type="range" min="12" max="48" step="1" value={burnFontSize} onChange={event => setBurnFontSize(Number(event.target.value))} /></label><label><span>لون النص</span><div className="color-picker"><input type="color" value={burnFontColor} onChange={event => setBurnFontColor(event.target.value)} /><code>{burnFontColor}</code></div></label><div className="burn-preview" style={{ fontFamily: burnFont, fontSize: `${Math.min(24, burnFontSize)}px`, color: burnFontColor }}>مثال الترجمة العربية</div></div>}

              {error && <div className="error-box"><AlertCircle size={18} /><div><strong>المعالجة وقفت هنا</strong><span>{error}</span></div><button onClick={() => setError("")} aria-label="إخفاء الرسالة"><X size={15} /></button></div>}

              <button className="primary-action" disabled={processing} onClick={handleSubmit}>{processing ? <><Loader2 size={19} className="spin" /> شغال على الفيديو...</> : <><Play size={18} fill="currentColor" /> ابدأ المعالجة</>}</button>
              <p className="microcopy">باستخدام الأداة، أنت بتأكد إن عندك الحق في تنزيل ومعالجة الفيديو.</p>
            </div>

            {(processing || result) && <div className="panel progress-panel">
              <div className="panel-heading compact"><div><span className="section-kicker">02 / المعالجة</span><h2>{result ? "الترجمة جاهزة للتنزيل" : "بنجهّز ترجمتك"}</h2></div>{result ? <span className="success-chip"><Check size={13} /> اكتملت</span> : <span className="processing-chip"><span /> قيد العمل</span>}</div>
              <div className="stage-track">{stageOrder.map((item, index) => <div className={`stage-item ${index < stageIndex ? "done" : ""} ${item === stage ? "current" : ""}`} key={item}><div className="stage-bullet">{index < stageIndex ? <Check size={14} /> : index === stageIndex && processing ? <Loader2 size={14} className="spin" /> : <span>{index + 1}</span>}</div><span>{stageLabels[item]}</span></div>)}</div>
              <div className="progress-line"><span style={{ width: `${result ? 100 : Math.max(10, (stageIndex / 4) * 100)}%` }} /></div>
              {result ? <div className="result-box"><div className="result-file"><div className="result-icon"><FileText size={22} /></div><div><strong>{result.title}</strong><span>{result.segmentCount} مقطع مترجم · لغة المصدر: {result.detectedLanguage}</span></div></div><div className="download-actions">{(Object.keys(formatLabels) as Format[]).map(kind => <button key={kind} className={kind === format ? "preferred" : ""} onClick={() => downloadFile(kind)}><ArrowDownToLine size={15} /> {formatLabels[kind]}</button>)}</div>{result.videoDownloadId && <a className="burned-download" href={`/api/download-video/${result.videoDownloadId}`} download={result.videoFileName}><Film size={17} /><span><strong>تحميل الفيديو بالترجمة المحروقة</strong><small>MP4 · الترجمة ثابتة داخل الصورة</small></span><ArrowDownToLine size={17} /></a>}{result.dubbedDownloadId && <a className="burned-download" href={`/api/download-video/${result.dubbedDownloadId}`} download={result.dubbedFileName}><WandSparkles size={17} /><span><strong>تحميل الفيديو بالدبلجة العربية</strong><small>MP4 · صوت عربي مولّد بالذكاء الاصطناعي</small></span><ArrowDownToLine size={17} /></a>}<div className="preview-quote">“{result.preview || "تم تجهيز الترجمة العربية بنجاح."}”</div></div> : <p className="status-line"><Loader2 size={15} className="spin" /> {stageLabels[stage]} — ممكن ياخد شوية وقت حسب طول الفيديو.</p>}
            </div>}
          </div>

          <aside className="side-column">
            <div className="panel history-panel"><div className="panel-heading compact"><div><span className="section-kicker">03 / نشاطك</span><h2>آخر المهام</h2></div><History size={19} className="muted-icon" /></div>{history.length ? <div className="history-list">{history.map(item => <div className="history-item" key={item.id}><div className={`history-status ${item.status}`}><FileText size={16} /></div><div className="history-copy"><strong title={item.title}>{item.title}</strong><span>{item.source} · {getRelativeDate(item.createdAt)}</span></div><div className={`history-badge ${item.status}`}>{item.status === "done" ? <><Check size={12} /> جاهز</> : <><AlertCircle size={12} /> فشل</>}</div></div>)}</div> : <div className="empty-history"><Clock3 size={24} /><p>لسه مفيش مهام هنا.</p><span>ابدأ بأول فيديو، وهتلاقيه ظاهر في السجل.</span></div>}<button className="history-link" onClick={() => { setMode("url"); document.querySelector(".converter-panel")?.scrollIntoView({ behavior: "smooth" }); }}><RotateCcw size={15} /> ترجمة فيديو جديد <ChevronLeft size={15} /></button></div>
            <div className="panel tip-panel"><div className="tip-icon"><Sparkles size={19} /></div><div><strong>نصيحة سريعة</strong><p>لو الفيديو طويل، اختار لغة المصدر يدويًا عشان التفريغ يطلع أدق.</p></div></div>
          </aside>
        </section>
      </main>
      <footer><span>ترجمان © 2026</span><span>مصمم للترجمة، مش لتجاوز الحماية.</span></footer>
    </div>
  );
}
