import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  FileAudio,
  FileText,
  Languages,
  Loader2,
  Mic,
  Pause,
  Play,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { fetchApiJson } from '../lib/apiClient';
import {
  buildSplitFileName,
  splitAudioFileToParts,
  stripExtension,
} from '../lib/audioSplitter';
import type { GeneratedMinutesPayload, SourceLanguage } from '../types/meeting';

interface AudioCaptureStudioProps {
  onMinutesGenerated: (
    payload: GeneratedMinutesPayload & {
      durationSeconds: number;
      sourceLanguage: SourceLanguage;
      meetingDate: string;
    }
  ) => Promise<void> | void;
}

interface AudioPartItem {
  file: File;
  previewUrl: string;
}

type InputMode = 'audio' | 'transcript';

const LANGUAGE_OPTIONS: Array<{ value: SourceLanguage; label: string }> = [
  { value: 'auto', label: 'อัตโนมัติ (TH / EN / JA)' },
  { value: 'th', label: 'ภาษาไทย (TH)' },
  { value: 'en', label: 'English (EN)' },
  { value: 'ja', label: '日本語 (JA)' },
];

const SIZE_LIMIT_OPTIONS: Array<{ mb: number; label: string }> = [
  { mb: 10, label: '10 MB (แนะนำ)' },
  { mb: 20, label: '20 MB' },
  { mb: 5, label: '5 MB' },
  { mb: 1, label: '1 MB' },
];

function formatTimer(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatBytesToMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function getSupportedRecorderMimeType(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function downloadFileToDevice(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const AudioCaptureStudio: React.FC<AudioCaptureStudioProps> = ({
  onMinutesGenerated,
}) => {
  const [inputMode, setInputMode] = useState<InputMode>('audio');
  const [sourceLanguage, setSourceLanguage] = useState<SourceLanguage>('auto');
  const [maxFileSizeMb, setMaxFileSizeMb] = useState<number>(10);
  const [titleHint, setTitleHint] = useState('');
  const [participants, setParticipants] = useState('');
  const [meetingDate, setMeetingDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );

  // Audio recording & split parts state
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [currentPartNumber, setCurrentPartNumber] = useState(1);
  const [currentPartBytes, setCurrentPartBytes] = useState(0);
  const [audioParts, setAudioParts] = useState<AudioPartItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isSplittingFile, setIsSplittingFile] = useState(false);
  const [splitProgress, setSplitProgress] = useState(0);
  const [splitNotice, setSplitNotice] = useState<string | null>(null);

  // Manual transcript mode
  const [manualTranscript, setManualTranscript] = useState('');

  // Processing state
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStage, setProcessingStage] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const currentSegmentBytesRef = useRef<number>(0);
  const partCounterRef = useRef<number>(1);
  const isRotatingSegmentRef = useRef<boolean>(false);
  const sessionBaseNameRef = useRef<string>('');
  const maxBytesRef = useRef<number>(10 * 1024 * 1024);
  const timerIntervalRef = useRef<number | null>(null);
  const elapsedRef = useRef<number>(0);

  // Waveform canvas refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    maxBytesRef.current = maxFileSizeMb * 1024 * 1024;
  }, [maxFileSizeMb]);

  useEffect(() => {
    return () => {
      cleanupRecorderResources();
      audioParts.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function cleanupRecorderResources() {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  }

  function startWaveformLoop() {
    const canvas = canvasRef.current;
    const analyser = analyserRef.current;
    if (!canvas || !analyser) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const draw = () => {
      animationFrameRef.current = requestAnimationFrame(draw);
      analyser.getByteFrequencyData(dataArray);

      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const barCount = 48;
      const gap = 4;
      const barWidth = Math.max(3, (width - gap * (barCount - 1)) / barCount);

      for (let i = 0; i < barCount; i++) {
        const idx = Math.floor((i * bufferLength) / barCount);
        const value = dataArray[idx] || 0;
        const norm = value / 255;
        const barHeight = Math.max(4, norm * (height - 8));
        const x = i * (barWidth + gap);
        const y = (height - barHeight) / 2;

        ctx.fillStyle = isPaused ? '#94A3B8' : '#4F46E5';
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 2);
        ctx.fill();
      }
    };

    draw();
  }

  function spawnRecorderSegment(stream: MediaStream) {
    const mimeType = getSupportedRecorderMimeType();
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);

    chunksRef.current = [];
    currentSegmentBytesRef.current = 0;
    setCurrentPartBytes(0);

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
        currentSegmentBytesRef.current += event.data.size;
        setCurrentPartBytes(currentSegmentBytesRef.current);

        // Automatically rotate to a new segment (-1, -2, ...) when reaching size limit
        if (
          currentSegmentBytesRef.current >= maxBytesRef.current &&
          !isRotatingSegmentRef.current &&
          recorder.state === 'recording'
        ) {
          isRotatingSegmentRef.current = true;
          recorder.stop();
        }
      }
    };

    recorder.onstop = () => {
      const finalMime = recorder.mimeType || 'audio/webm';
      const blob = new Blob(chunksRef.current, { type: finalMime });
      const ext = finalMime.includes('mp4')
        ? 'm4a'
        : finalMime.includes('ogg')
          ? 'ogg'
          : 'webm';

      const partIdx = partCounterRef.current;
      const isMultiPart = partIdx > 1 || isRotatingSegmentRef.current;
      const fileName = isMultiPart
        ? buildSplitFileName(sessionBaseNameRef.current, partIdx, ext)
        : `${sessionBaseNameRef.current}.${ext}`;

      if (blob.size > 0) {
        const file = new File([blob], fileName, { type: finalMime });
        const previewUrl = URL.createObjectURL(file);
        setAudioParts((prev) => [...prev, { file, previewUrl }]);
      }

      if (isRotatingSegmentRef.current && mediaStreamRef.current) {
        partCounterRef.current += 1;
        setCurrentPartNumber(partCounterRef.current);
        setSplitNotice(
          `ไฟล์บันทึกเสียงเกินขนาด ${maxFileSizeMb} MB ระบบได้บันทึกแยกเป็นไฟล์ -1, -2... ให้อัตโนมัติ`
        );
        isRotatingSegmentRef.current = false;
        spawnRecorderSegment(mediaStreamRef.current);
      } else {
        cleanupRecorderResources();
        setIsRecording(false);
        setIsPaused(false);
      }
    };

    mediaRecorderRef.current = recorder;
    recorder.start(500);
  }

  async function handleStartRecording() {
    setErrorMessage(null);
    setSplitNotice(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErrorMessage('เบราว์เซอร์นี้ไม่รองรับการบันทึกเสียงจากไมโครโฟน กรุณาอัปโหลดไฟล์เสียงแทน');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      // Clear any previous recording parts
      audioParts.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setAudioParts([]);

      const cleanTitle = (titleHint || `meeting_${meetingDate}`)
        .replace(/[^a-zA-Z0-9\u0E00-\u0E7F_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48);
      sessionBaseNameRef.current = cleanTitle || `meeting_${Date.now()}`;
      partCounterRef.current = 1;
      setCurrentPartNumber(1);
      isRotatingSegmentRef.current = false;

      elapsedRef.current = 0;
      setElapsedSeconds(0);

      // Web Audio Analyser for real microphone waveform
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const audioCtx = new AudioCtx();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      analyserRef.current = analyser;

      spawnRecorderSegment(stream);
      setIsRecording(true);
      setIsPaused(false);

      timerIntervalRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSeconds(elapsedRef.current);
      }, 1000);

      requestAnimationFrame(() => startWaveformLoop());
    } catch (err) {
      cleanupRecorderResources();
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('denied')) {
        setErrorMessage('ไม่ได้รับอนุญาตให้เข้าถึงไมโครโฟน กรุณาเปิดสิทธิ์ไมโครโฟนหรืออัปโหลดไฟล์เสียง');
      } else {
        setErrorMessage(`ไม่สามารถเริ่มบันทึกเสียงได้: ${msg}`);
      }
    }
  }

  function handlePauseResume() {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;

    if (recorder.state === 'recording') {
      recorder.pause();
      setIsPaused(true);
      if (timerIntervalRef.current !== null) {
        window.clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
    } else if (recorder.state === 'paused') {
      recorder.resume();
      setIsPaused(false);
      timerIntervalRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSeconds(elapsedRef.current);
      }, 1000);
    }
  }

  function handleStopRecording() {
    isRotatingSegmentRef.current = false;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      cleanupRecorderResources();
      setIsRecording(false);
      setIsPaused(false);
    }
  }

  async function attachUploadedFile(file: File) {
    setErrorMessage(null);
    setSplitNotice(null);

    audioParts.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setAudioParts([]);
    elapsedRef.current = 0;
    setElapsedSeconds(0);

    const limitBytes = maxFileSizeMb * 1024 * 1024;

    if (file.size <= limitBytes) {
      const previewUrl = URL.createObjectURL(file);
      setAudioParts([{ file, previewUrl }]);

      const probe = new Audio(previewUrl);
      probe.onloadedmetadata = () => {
        if (Number.isFinite(probe.duration) && probe.duration > 0) {
          const rounded = Math.round(probe.duration);
          elapsedRef.current = rounded;
          setElapsedSeconds(rounded);
        }
      };
      return;
    }

    // File exceeds configured max size -> automatically split into -1, -2, ...
    setIsSplittingFile(true);
    setSplitProgress(5);
    try {
      const { files, totalDurationSeconds } = await splitAudioFileToParts(
        file,
        limitBytes,
        (pct) => setSplitProgress(pct)
      );

      const newParts = files.map((partFile) => ({
        file: partFile,
        previewUrl: URL.createObjectURL(partFile),
      }));

      setAudioParts(newParts);
      elapsedRef.current = totalDurationSeconds;
      setElapsedSeconds(totalDurationSeconds);

      const { base } = stripExtension(file.name);
      setSplitNotice(
        `ไฟล์ "${file.name}" มีขนาด ${formatBytesToMb(file.size)} MB (เกิน ${maxFileSizeMb} MB) ระบบได้แบ่งเป็น ${files.length} ไฟล์อัตโนมัติ (${base}-1.wav ถึง ${base}-${files.length}.wav)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(
        `ไม่สามารถแบ่งไฟล์เสียงขนาดใหญ่อัตโนมัติได้: ${msg}`
      );
    } finally {
      setIsSplittingFile(false);
      setSplitProgress(0);
    }
  }

  function handleClearAudio() {
    audioParts.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setAudioParts([]);
    setSplitNotice(null);
    elapsedRef.current = 0;
    setElapsedSeconds(0);
  }

  async function handleSubmitAudio() {
    if (audioParts.length === 0) return;
    setErrorMessage(null);
    setIsProcessing(true);

    try {
      if (audioParts.length === 1) {
        const singleFile = audioParts[0].file;
        setProcessingStage('กำลังอัปโหลดและถอดเสียงด้วย AI (รองรับ TH / EN / JA)...');

        const formData = new FormData();
        formData.append('audio', singleFile);
        formData.append('sourceLanguage', sourceLanguage);
        formData.append('participants', participants);
        formData.append('titleHint', titleHint);
        formData.append('meetingDate', meetingDate);

        const stageTimer = window.setTimeout(() => {
          setProcessingStage('กำลังสรุปรายงานการประชุมภาษาไทยและแปลเป็นภาษาอังกฤษ...');
        }, 3500);

        let data: GeneratedMinutesPayload;
        try {
          data = await fetchApiJson<GeneratedMinutesPayload>(
            '/api/meetings/transcribe-and-summarize',
            {
              method: 'POST',
              body: formData,
            },
            'เกิดข้อผิดพลาดในการถอดเสียงและสรุปเนื้อหา'
          );
        } finally {
          window.clearTimeout(stageTimer);
        }

        await onMinutesGenerated({
          ...data,
          durationSeconds: elapsedSeconds,
          sourceLanguage,
          meetingDate,
        });
        return;
      }

      // Multi-part (-1, -2, ...) sequential transcription + unified summarization
      const transcriptParts: string[] = [];
      for (let i = 0; i < audioParts.length; i++) {
        const part = audioParts[i];
        setProcessingStage(
          `กำลังถอดเสียงไฟล์ส่วนที่ ${i + 1}/${audioParts.length} (${part.file.name})...`
        );

        const formData = new FormData();
        formData.append('audio', part.file);
        formData.append('sourceLanguage', sourceLanguage);

        const partResult = await fetchApiJson<{ transcript: string }>(
          '/api/meetings/transcribe-only',
          {
            method: 'POST',
            body: formData,
          },
          `ไม่สามารถถอดเสียงไฟล์ส่วนที่ ${i + 1} ได้`
        );

        transcriptParts.push(
          `--- ส่วนที่ ${i + 1} (${part.file.name}) ---\n${partResult.transcript}`
        );
      }

      const combinedTranscript = transcriptParts.join('\n\n');
      setProcessingStage(
        `ถอดเสียงครบทั้ง ${audioParts.length} ไฟล์แล้ว กำลังสรุปเป็นรายงานการประชุมฉบับเดียว (TH / EN)...`
      );

      const summaryData = await fetchApiJson<GeneratedMinutesPayload>(
        '/api/meetings/summarize-transcript',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transcript: combinedTranscript,
            participants,
            titleHint,
            meetingDate,
          }),
        },
        'เกิดข้อผิดพลาดในการสรุปรายงานจากไฟล์ที่แบ่งส่วน'
      );

      await onMinutesGenerated({
        ...summaryData,
        durationSeconds: elapsedSeconds,
        sourceLanguage,
        meetingDate,
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'ไม่สามารถประมวลผลไฟล์เสียงได้'
      );
    } finally {
      setIsProcessing(false);
      setProcessingStage('');
    }
  }

  async function handleSubmitManualTranscript() {
    if (!manualTranscript.trim()) {
      setErrorMessage('กรุณาวางข้อความบทถอดเสียงหรือบันทึกการประชุม');
      return;
    }
    setErrorMessage(null);
    setIsProcessing(true);
    setProcessingStage('กำลังสรุปเนื้อหาและจัดทำรายงานการประชุมสองภาษา (TH / EN)...');

    try {
      const data = await fetchApiJson<GeneratedMinutesPayload>(
        '/api/meetings/summarize-transcript',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transcript: manualTranscript,
            participants,
            titleHint,
            meetingDate,
          }),
        },
        'เกิดข้อผิดพลาดในการสรุปรายงาน'
      );
      await onMinutesGenerated({
        ...data,
        durationSeconds: 0,
        sourceLanguage,
        meetingDate,
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'ไม่สามารถสรุปข้อความได้');
    } finally {
      setIsProcessing(false);
      setProcessingStage('');
    }
  }

  const totalPartsBytes = audioParts.reduce((sum, p) => sum + p.file.size, 0);

  return (
    <div className="max-w-4xl mx-auto py-8 px-6 space-y-8">
      {/* Studio Heading */}
      <div className="space-y-2 border-b border-slate-200 pb-6">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900">
          บันทึกการประชุมใหม่
        </h1>
        <p className="text-sm sm:text-base text-slate-600 max-w-2xl leading-relaxed">
          บันทึกเสียงจากไมโครโฟนหรืออัปโหลดไฟล์เสียง AI จะถอดความภาษาไทย อังกฤษ และญี่ปุ่นอัตโนมัติ พร้อมสรุปรายงานการประชุมภาษาไทยและแปลเป็นภาษาอังกฤษในทันที
        </p>
      </div>

      {/* Mode Switcher & Language + Split Size Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="รูปแบบการนำเข้าข้อมูลการประชุม"
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200"
        >
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'audio'}
            onClick={() => setInputMode('audio')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              inputMode === 'audio'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Mic className="w-4 h-4" />
            บันทึกเสียง / อัปโหลดไฟล์
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'transcript'}
            onClick={() => setInputMode('transcript')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              inputMode === 'transcript'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-4 h-4" />
            วางข้อความบทถอดเสียง
          </button>
        </div>

        {/* Language Selector */}
        {inputMode === 'audio' && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
              <Languages className="w-3.5 h-3.5" />
              ภาษาในเสียง:
            </span>
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
              {LANGUAGE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSourceLanguage(opt.value)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    sourceLanguage === opt.value
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Optional Meeting Context Fields + Auto-Split Size Limit */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 bg-white border border-slate-200 rounded-xl p-5">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-600">
            หัวข้อการประชุม (ไม่บังคับ)
          </span>
          <input
            type="text"
            value={titleHint}
            onChange={(e) => setTitleHint(e.target.value)}
            placeholder="เช่น ประชุมวางแผนไตรมาส 2"
            maxLength={180}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-600">
            วันที่ประชุม
          </span>
          <input
            type="date"
            value={meetingDate}
            onChange={(e) => setMeetingDate(e.target.value)}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-600">
            ผู้เข้าร่วมประชุม (ไม่บังคับ)
          </span>
          <input
            type="text"
            value={participants}
            onChange={(e) => setParticipants(e.target.value)}
            placeholder="เช่น สมชาย, Kenji, Sarah"
            maxLength={450}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-600">
            ขนาดสูงสุดก่อนแยกไฟล์ (-1, -2)
          </span>
          <select
            value={maxFileSizeMb}
            disabled={isRecording || isProcessing || isSplittingFile}
            onChange={(e) => setMaxFileSizeMb(Number(e.target.value))}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
          >
            {SIZE_LIMIT_OPTIONS.map((opt) => (
              <option key={opt.mb} value={opt.mb}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Main Capture Surface */}
      {inputMode === 'audio' ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
          {/* Live Recorder Panel */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 pb-6 border-b border-slate-200">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5">
                {isRecording && !isPaused && (
                  <span
                    aria-label="กำลังบันทึกเสียง"
                    className="inline-block w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse"
                  />
                )}
                <h2 className="text-base font-semibold text-slate-900">
                  {isRecording
                    ? isPaused
                      ? 'พักการบันทึกเสียงชั่วคราว'
                      : `กำลังบันทึกเสียงการประชุม (ส่วนที่ ${currentPartNumber})...`
                    : 'บันทึกเสียงสดผ่านไมโครโฟน'}
                </h2>
              </div>
              <p className="text-xs text-slate-500 tabular-nums">
                {isRecording
                  ? `ขนาดไฟล์ปัจจุบัน ${formatBytesToMb(currentPartBytes)} / ${maxFileSizeMb} MB · แยกไฟล์อัตโนมัติเมื่อเกินขนาดที่ตั้งไว้`
                  : `รองรับ ไทย · อังกฤษ · ญี่ปุ่น · แยกไฟล์อัตโนมัติเป็น -1, -2 เมื่อเกิน ${maxFileSizeMb} MB`}
              </p>
            </div>

            <div className="flex items-center gap-4">
              <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {formatTimer(elapsedSeconds)}
              </span>

              {!isRecording ? (
                <button
                  type="button"
                  onClick={handleStartRecording}
                  disabled={isProcessing || isSplittingFile}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Mic className="w-4 h-4" />
                  เริ่มบันทึกเสียง
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handlePauseResume}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
                  >
                    {isPaused ? (
                      <>
                        <Play className="w-4 h-4" />
                        บันทึกต่อ
                      </>
                    ) : (
                      <>
                        <Pause className="w-4 h-4" />
                        พัก
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleStopRecording}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    หยุดบันทึก
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Real-time Waveform Canvas while Recording */}
          {isRecording && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 flex flex-col items-center gap-2">
              <canvas
                ref={canvasRef}
                width={640}
                height={72}
                className="w-full max-w-2xl h-16"
              />
              {audioParts.length > 0 && (
                <p className="text-xs text-slate-600 tabular-nums">
                  บันทึกไฟล์ก่อนหน้าเสร็จแล้ว {audioParts.length} ไฟล์ (
                  {audioParts.map((p) => p.file.name).join(', ')})
                </p>
              )}
            </div>
          )}

          {/* Splitting Progress State */}
          {isSplittingFile && (
            <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Loader2 className="w-5 h-5 text-indigo-600 animate-spin shrink-0" />
                <div>
                  <p className="text-sm font-medium text-slate-900">
                    กำลังแยกไฟล์เสียงขนาดใหญ่เป็นส่วนย่อย (-1, -2...)
                  </p>
                  <p className="text-xs text-slate-600">
                    กำลังประมวลผลเสียงให้แต่ละไฟล์มีขนาดไม่เกิน {maxFileSizeMb} MB
                  </p>
                </div>
              </div>
              <span className="font-mono text-sm font-semibold text-indigo-700 tabular-nums">
                {splitProgress}%
              </span>
            </div>
          )}

          {/* Auto-Split Notification */}
          {splitNotice && !isSplittingFile && (
            <div className="p-4 bg-indigo-50/60 border border-indigo-200 rounded-xl text-xs sm:text-sm text-indigo-950">
              {splitNotice}
            </div>
          )}

          {/* File Upload Dropzone or Attached Audio Parts */}
          {audioParts.length === 0 && !isSplittingFile ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped && !isRecording) void attachUploadedFile(dropped);
              }}
              onClick={() => !isRecording && fileInputRef.current?.click()}
              className={`border border-dashed rounded-xl p-8 text-center transition-colors cursor-pointer ${
                isDragging
                  ? 'border-indigo-500 bg-indigo-50/50'
                  : 'border-slate-300 bg-slate-50/60 hover:border-slate-400 hover:bg-slate-50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.flac"
                className="hidden"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) void attachUploadedFile(chosen);
                  e.target.value = '';
                }}
              />
              <div className="mx-auto w-11 h-11 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-600 mb-3">
                <Upload className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-800">
                หรือลากไฟล์เสียงมาวางที่นี่เพื่อถอดความอัตโนมัติ
              </p>
              <p className="text-xs text-slate-500 mt-1">
                รองรับ MP3, WAV, M4A, WebM, OGG, FLAC · หากไฟล์เกิน {maxFileSizeMb} MB ระบบจะแบ่งเป็น -1, -2... ให้อัตโนมัติ
              </p>
            </div>
          ) : (
            audioParts.length > 0 &&
            !isRecording && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">
                      ไฟล์เสียงที่พร้อมใช้งาน ({audioParts.length} ไฟล์)
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      ขนาดรวม {formatBytesToMb(totalPartsBytes)} MB · ระยะเวลา{' '}
                      {formatTimer(elapsedSeconds)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearAudio}
                    disabled={isProcessing}
                    aria-label="ลบไฟล์เสียง"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-600 bg-white border border-slate-200 rounded-lg transition-colors shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    เปลี่ยนไฟล์
                  </button>
                </div>

                <div className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-lg">
                  {audioParts.map((part, idx) => (
                    <div key={`${part.file.name}-${idx}`} className="p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileAudio className="w-4 h-4 text-indigo-600 shrink-0" />
                          <span className="text-sm font-medium text-slate-900 truncate">
                            {part.file.name}
                          </span>
                          <span className="text-xs text-slate-500 tabular-nums shrink-0">
                            · {formatBytesToMb(part.file.size)} MB
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => downloadFileToDevice(part.file)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          บันทึกไฟล์
                        </button>
                      </div>
                      <audio
                        controls
                        src={part.previewUrl}
                        className="w-full h-9"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-end pt-1">
                  <button
                    type="button"
                    onClick={handleSubmitAudio}
                    disabled={isProcessing || isRecording || isSplittingFile}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                  >
                    {isProcessing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        {processingStage || 'กำลังประมวลผล...'}
                      </>
                    ) : (
                      `ถอดเสียงและสร้างรายงาน (${audioParts.length > 1 ? `รวม ${audioParts.length} ไฟล์` : 'TH / EN'})`
                    )}
                  </button>
                </div>
              </div>
            )
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              วางบทถอดเสียงหรือบันทึกการประชุม (ไทย / อังกฤษ / ญี่ปุ่น)
            </h2>
            <p className="text-xs text-slate-500">
              AI จะวิเคราะห์เนื้อหา สรุปประเด็นสำคัญ มติที่ประชุม และรายการงานที่ต้องติดตามเป็นภาษาไทยพร้อมคำแปลภาษาอังกฤษ
            </p>
          </div>
          <textarea
            value={manualTranscript}
            onChange={(e) => setManualTranscript(e.target.value)}
            rows={10}
            placeholder="ตัวอย่าง:&#10;[00:00] คุณธนา: สวัสดีครับ วันนี้เรามาสรุปแผนเปิดตัวสินค้า Q2 ร่วมกับทีมโตเกียว&#10;[00:45] Kenji: Thank you. From Tokyo side, localization will be ready by May 15.&#10;[01:20] 佐藤: 日本語版の最終確認は来週の金曜日までに完了します。"
            className="w-full p-4 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
          />
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={handleSubmitManualTranscript}
              disabled={isProcessing || !manualTranscript.trim()}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {processingStage || 'กำลังสรุปเนื้อหา...'}
                </>
              ) : (
                'สรุปและจัดทำรายงาน (TH / EN)'
              )}
            </button>
          </div>
        </div>
      )}

      {/* Error Alert */}
      {errorMessage && (
        <div
          role="alert"
          className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 flex items-start justify-between gap-4"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-xs font-medium text-red-700 hover:underline shrink-0"
          >
            ปิด
          </button>
        </div>
      )}
    </div>
  );
};
