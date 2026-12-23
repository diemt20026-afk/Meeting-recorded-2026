import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer, { MulterError } from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
// 12 MB raw binary ~= 16 MB base64, safely below Gemini's 20 MB inline limit
const MAX_INLINE_AUDIO_BYTES = 12 * 1024 * 1024;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const transcribeAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 31 * 1024 * 1024,
  },
});

const minutesResponseSchema = {
  type: Type.OBJECT,
  properties: {
    titleTh: {
      type: Type.STRING,
      description: 'Concise, formal meeting title in Thai (1 line, max 160 chars).',
    },
    titleEn: {
      type: Type.STRING,
      description: 'Natural, formal English translation of the meeting title (1 line, max 160 chars).',
    },
    detectedLanguages: {
      type: Type.STRING,
      description: 'Comma-separated languages present in the transcript, e.g. "Thai, English" or "Thai, Japanese, English".',
    },
    participants: {
      type: Type.STRING,
      description: 'Comma-separated list of participant names or roles mentioned, or empty string if none.',
    },
    summaryTh: {
      type: Type.STRING,
      description:
        'Well-structured formal meeting minutes in Thai covering: 1) วัตถุประสงค์การประชุม (Objective), 2) สรุปสาระสำคัญและประเด็นที่หารือ (Key Discussion Points), 3) แนวทางดำเนินงานถัดไป (Next Steps). Use clear paragraph breaks and bullet lines.',
    },
    summaryEn: {
      type: Type.STRING,
      description:
        'Accurate, professional English translation of summaryTh preserving all facts, numbers, names, and structure (Objective, Key Discussion Points, Next Steps).',
    },
    keyDecisionsTh: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'List of concrete decisions agreed upon during the meeting in Thai (up to 15 items).',
    },
    keyDecisionsEn: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'English translation of each decision in keyDecisionsTh in matching order.',
    },
    actionItems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          taskTh: { type: Type.STRING, description: 'Action task description in Thai.' },
          taskEn: { type: Type.STRING, description: 'Action task description in English.' },
          owner: { type: Type.STRING, description: 'Responsible person or team, or "ยังไม่ระบุ / TBD".' },
          dueDate: { type: Type.STRING, description: 'Target deadline or timeframe, or "TBD".' },
        },
        required: ['taskTh', 'taskEn', 'owner', 'dueDate'],
      },
      description: 'Action items extracted from the meeting (up to 20 items).',
    },
  },
  required: [
    'titleTh',
    'titleEn',
    'detectedLanguages',
    'participants',
    'summaryTh',
    'summaryEn',
    'keyDecisionsTh',
    'keyDecisionsEn',
    'actionItems',
  ],
};

function normalizeMimeType(rawMime: string, originalName?: string): string {
  const lower = (rawMime || '').split(';')[0].trim().toLowerCase();
  if (lower && lower !== 'application/octet-stream') {
    if (lower === 'audio/x-m4a' || lower === 'audio/m4a') return 'audio/mp4';
    if (lower === 'audio/x-wav') return 'audio/wav';
    if (lower === 'video/webm') return 'audio/webm';
    return lower;
  }
  const ext = (originalName || '').split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'mp3':
      return 'audio/mp3';
    case 'wav':
      return 'audio/wav';
    case 'm4a':
    case 'mp4':
      return 'audio/mp4';
    case 'ogg':
      return 'audio/ogg';
    case 'flac':
      return 'audio/flac';
    case 'aac':
      return 'audio/aac';
    default:
      return 'audio/webm';
  }
}

function buildTranscriptionPrompt(sourceLanguage: string): string {
  const langGuide =
    sourceLanguage === 'th'
      ? 'Primary spoken language is Thai (may include English/Japanese technical terms).'
      : sourceLanguage === 'en'
        ? 'Primary spoken language is English (may include Thai/Japanese terms).'
        : sourceLanguage === 'ja'
          ? 'Primary spoken language is Japanese (may include Thai/English terms).'
          : 'The audio may contain Thai (ไทย), English, and/or Japanese (日本語), including mixed-language code-switching.';

  return [
    'Transcribe this meeting audio verbatim and accurately.',
    langGuide,
    'Keep each spoken utterance in its original spoken language (do NOT translate during transcription; preserve Thai in Thai script, English in English, and Japanese in Japanese script).',
    'Identify speakers as Speaker 1, Speaker 2, etc. (or by name if explicitly introduced) and prefix turns with [MM:SS] timestamps when discernible.',
    'Do not add commentary before or after the transcript.',
  ].join(' ');
}

function extractErrorText(err: unknown): string {
  let raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; status?: string; code?: number } };
    if (parsed?.error?.message) {
      raw = `${parsed.error.code || ''} ${parsed.error.status || ''} ${parsed.error.message}`.trim();
    }
  } catch {
    // Keep raw string when not JSON
  }
  return raw;
}

function isTransientDemandError(err: unknown): boolean {
  const raw = extractErrorText(err).toLowerCase();
  return (
    raw.includes('503') ||
    raw.includes('unavailable') ||
    raw.includes('high demand') ||
    raw.includes('overloaded') ||
    raw.includes('try again later') ||
    raw.includes('timeout') ||
    raw.includes('internal') ||
    raw.includes('econnreset') ||
    raw.includes('etimedout') ||
    raw.includes('fetch failed')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`503 timeout: ${label} exceeded ${ms}ms`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function withRetry<T>(
  operation: () => Promise<T>,
  label: string,
  maxAttempts = 2
): Promise<T> {
  const backoffDelays = [800, 1800];
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const transient = isTransientDemandError(err);
      if (!transient || attempt === maxAttempts) {
        throw err;
      }
      const baseDelay = backoffDelays[attempt - 1] ?? 1800;
      const jitter = Math.floor(Math.random() * 250);
      const waitMs = baseDelay + jitter;
      console.warn(
        `[${label}] Transient AI error on attempt ${attempt}/${maxAttempts}, retrying in ${waitMs}ms:`,
        extractErrorText(err)
      );
      await sleep(waitMs);
    }
  }

  throw lastError;
}

async function generateStructuredJson(params: {
  contents: string;
  systemInstruction?: string;
  responseSchema: Record<string, unknown>;
  label: string;
}): Promise<string> {
  const { contents, systemInstruction, responseSchema, label } = params;

  try {
    const response = await withTimeout(
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          responseMimeType: 'application/json',
          responseSchema,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      }),
      25000,
      `${label}:gemini-4-hydrogen`
    );
    return (response.text ?? '{}').trim();
  } catch (err) {
    if (isTransientDemandError(err)) {
      console.warn(
        `[${label}] gemini-4-hydrogen slow or unavailable (${extractErrorText(err)}); switching to gemini-3.5-flash-lite.`
      );
      const fallbackRes = await withRetry(
        () =>
          withTimeout(
            ai.models.generateContent({
              model: 'gemini-3.5-flash-lite',
              contents,
              config: {
                ...(systemInstruction ? { systemInstruction } : {}),
                responseMimeType: 'application/json',
                responseSchema,
              },
            }),
            20000,
            `${label}:gemini-3.5-flash-lite`
          ),
        `${label}:gemini-3.5-flash-lite`,
        2
      );
      return (fallbackRes.text ?? '{}').trim();
    }
    throw err;
  }
}

async function waitForUploadedFileActive(name: string): Promise<void> {
  for (let i = 0; i < 15; i++) {
    const info = await transcribeAi.files.get({ name });
    const state = String(info.state || '');
    if (state === 'ACTIVE' || !state) return;
    if (state === 'FAILED') {
      throw new Error('การเตรียมไฟล์เสียงบนเซิร์ฟเวอร์ AI ล้มเหลว กรุณาลองใหม่อีกครั้ง');
    }
    await sleep(1500);
  }
}

async function transcribeAudioBuffer(params: {
  buffer: Buffer;
  mimeType: string;
  transcriptionPrompt: string;
  label: string;
}): Promise<string> {
  const { buffer, mimeType, transcriptionPrompt, label } = params;

  const runWithModel = async (model: string, timeoutMs: number): Promise<string> => {
    if (buffer.length <= MAX_INLINE_AUDIO_BYTES) {
      const base64Audio = buffer.toString('base64');
      const transcribeRes = await withTimeout(
        transcribeAi.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: base64Audio,
                },
              },
              { text: transcriptionPrompt },
            ],
          },
        }),
        timeoutMs,
        `${label}-inline:${model}`
      );
      return (transcribeRes.text ?? '').trim();
    }

    const uploadedFile = await withTimeout(
      transcribeAi.files.upload({
        file: new Blob([new Uint8Array(buffer)], { type: mimeType }),
        config: { mimeType },
      }),
      35000,
      `${label}-upload:${model}`
    );

    try {
      if (uploadedFile.name) {
        await waitForUploadedFileActive(uploadedFile.name);
      }
      const transcribeRes = await withTimeout(
        transcribeAi.models.generateContent({
          model,
          contents: {
            parts: [
              {
                fileData: {
                  fileUri: uploadedFile.uri,
                  mimeType: uploadedFile.mimeType || mimeType,
                },
              },
              { text: transcriptionPrompt },
            ],
          },
        }),
        timeoutMs,
        `${label}-file:${model}`
      );
      return (transcribeRes.text ?? '').trim();
    } finally {
      if (uploadedFile.name) {
        await transcribeAi.files.delete({ name: uploadedFile.name }).catch(() => {});
      }
    }
  };

  try {
    return await runWithModel('gemini-3.5-transcribe', 55000);
  } catch (err) {
    if (isTransientDemandError(err)) {
      console.warn(
        `[${label}] gemini-3.5-transcribe slow or unavailable (${extractErrorText(err)}); switching to gemini-3.5-flash-lite.`
      );
      return await withRetry(
        () => runWithModel('gemini-3.5-flash-lite', 45000),
        `${label}:fallback`,
        2
      );
    }
    throw err;
  }
}

async function generateBilingualMinutes(params: {
  transcript: string;
  participantsHint?: string;
  titleHint?: string;
  meetingDate?: string;
}) {
  const { transcript, participantsHint, titleHint, meetingDate } = params;

  const prompt = [
    'Analyze the following multilingual meeting transcript (which may contain Thai, English, and/or Japanese).',
    'Produce formal, executive-ready meeting minutes in BOTH Thai (primary record) and English (complete professional translation).',
    meetingDate ? `Meeting Date: ${meetingDate}` : '',
    titleHint ? `Meeting Title Hint: ${titleHint}` : '',
    participantsHint ? `Participants Hint: ${participantsHint}` : '',
    '',
    '--- TRANSCRIPT ---',
    transcript.slice(0, 110000),
  ]
    .filter(Boolean)
    .join('\n');

  const rawText = await generateStructuredJson({
    contents: prompt,
    systemInstruction:
      'You are an expert bilingual corporate secretary fluent in Thai, English, and Japanese. Always extract factual information strictly from the transcript without inventing facts. Produce formal, clear Thai meeting minutes (ภาษาทางการที่อ่านง่าย) alongside an exact, idiomatic English translation.',
    responseSchema: minutesResponseSchema,
    label: 'minutes',
  });

  const parsed = JSON.parse(rawText) as {
    titleTh?: string;
    titleEn?: string;
    detectedLanguages?: string;
    participants?: string;
    summaryTh?: string;
    summaryEn?: string;
    keyDecisionsTh?: string[];
    keyDecisionsEn?: string[];
    actionItems?: Array<{
      taskTh?: string;
      taskEn?: string;
      owner?: string;
      dueDate?: string;
    }>;
  };

  return {
    titleTh: (parsed.titleTh || titleHint || 'บันทึกการประชุม').slice(0, 200),
    titleEn: (parsed.titleEn || titleHint || 'Meeting Minutes').slice(0, 200),
    detectedLanguages: (parsed.detectedLanguages || 'Thai').slice(0, 100),
    participants: (parsed.participants || participantsHint || '').slice(0, 500),
    summaryTh: (parsed.summaryTh || '').slice(0, 40000),
    summaryEn: (parsed.summaryEn || '').slice(0, 40000),
    keyDecisionsTh: Array.isArray(parsed.keyDecisionsTh)
      ? parsed.keyDecisionsTh.slice(0, 30).map((s) => String(s).slice(0, 500))
      : [],
    keyDecisionsEn: Array.isArray(parsed.keyDecisionsEn)
      ? parsed.keyDecisionsEn.slice(0, 30).map((s) => String(s).slice(0, 500))
      : [],
    actionItems: Array.isArray(parsed.actionItems)
      ? parsed.actionItems.slice(0, 40).map((item) => ({
          taskTh: String(item.taskTh || '').slice(0, 500),
          taskEn: String(item.taskEn || '').slice(0, 500),
          owner: String(item.owner || 'TBD').slice(0, 120),
          dueDate: String(item.dueDate || 'TBD').slice(0, 40),
          completed: false,
        }))
      : [],
  };
}

function getApiErrorStatusAndMessage(err: unknown): { status: number; message: string } {
  const raw = extractErrorText(err);
  const lower = raw.toLowerCase();
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'API key ไม่ถูกต้องหรือไม่มีสิทธิ์ กรุณาตรวจสอบ GEMINI_API_KEY ใน Settings > Secrets',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'โควตาการใช้งาน AI เต็มชั่วคราว กรุณารอสักครู่แล้วลองใหม่อีกครั้ง',
    };
  }
  if (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    return {
      status: 503,
      message:
        'ขณะนี้ระบบ AI มีผู้ใช้งานหนาแน่นชั่วคราว (High Demand) ระบบได้ลองส่งคำขอซ้ำให้อัตโนมัติแล้วแต่ยังไม่สำเร็จ กรุณารอสักครู่แล้วกดลองใหม่อีกครั้ง',
    };
  }
  return {
    status: 500,
    message: raw || 'เกิดข้อผิดพลาดในการประมวลผล AI',
  };
}

async function startServer() {
  const app = express();
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post(
    '/api/meetings/transcribe-and-summarize',
    upload.single('audio'),
    async (req: Request, res: Response) => {
      try {
        if (!process.env.GEMINI_API_KEY) {
          res.status(500).json({ error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์' });
          return;
        }

        const file = req.file;
        if (!file || !file.buffer || file.buffer.length === 0) {
          res.status(400).json({ error: 'ไม่พบไฟล์เสียงสำหรับถอดความ' });
          return;
        }

        const sourceLanguage = String(req.body?.sourceLanguage || 'auto');
        const participantsHint = String(req.body?.participants || '').trim();
        const titleHint = String(req.body?.titleHint || '').trim();
        const meetingDate = String(req.body?.meetingDate || '').trim();
        const mimeType = normalizeMimeType(file.mimetype, file.originalname);
        const transcriptionPrompt = buildTranscriptionPrompt(sourceLanguage);

        const transcript = await transcribeAudioBuffer({
          buffer: file.buffer,
          mimeType,
          transcriptionPrompt,
          label: 'transcribe',
        });

        if (!transcript) {
          res.status(422).json({
            error: 'ไม่สามารถถอดเสียงจากไฟล์นี้ได้ กรุณาตรวจสอบว่าไฟล์มีเสียงพูดชัดเจนและลองใหม่อีกครั้ง',
          });
          return;
        }

        const minutes = await generateBilingualMinutes({
          transcript,
          participantsHint,
          titleHint,
          meetingDate,
        });

        res.json({
          transcript: transcript.slice(0, 120000),
          ...minutes,
        });
      } catch (err) {
        console.error('Transcription error:', err);
        const { status, message } = getApiErrorStatusAndMessage(err);
        res.status(status).json({ error: message });
      }
    }
  );

  app.post(
    '/api/meetings/transcribe-only',
    upload.single('audio'),
    async (req: Request, res: Response) => {
      try {
        if (!process.env.GEMINI_API_KEY) {
          res.status(500).json({ error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์' });
          return;
        }

        const file = req.file;
        if (!file || !file.buffer || file.buffer.length === 0) {
          res.status(400).json({ error: 'ไม่พบไฟล์เสียงสำหรับถอดความ' });
          return;
        }

        const sourceLanguage = String(req.body?.sourceLanguage || 'auto');
        const mimeType = normalizeMimeType(file.mimetype, file.originalname);
        const transcriptionPrompt = buildTranscriptionPrompt(sourceLanguage);
        const transcript = await transcribeAudioBuffer({
          buffer: file.buffer,
          mimeType,
          transcriptionPrompt,
          label: 'transcribe-only',
        });

        if (!transcript) {
          res.status(422).json({
            error: 'ไม่สามารถถอดเสียงจากส่วนนี้ได้ กรุณาตรวจสอบว่าไฟล์มีเสียงพูดชัดเจน',
          });
          return;
        }

        res.json({ transcript: transcript.slice(0, 120000) });
      } catch (err) {
        console.error('Transcribe-only error:', err);
        const { status, message } = getApiErrorStatusAndMessage(err);
        res.status(status).json({ error: message });
      }
    }
  );

  app.post('/api/meetings/summarize-transcript', async (req: Request, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์' });
        return;
      }

      const transcript = String(req.body?.transcript || '').trim();
      if (!transcript) {
        res.status(400).json({ error: 'กรุณาระบุข้อความถอดเสียงหรือบันทึกการประชุม' });
        return;
      }

      const minutes = await generateBilingualMinutes({
        transcript,
        participantsHint: String(req.body?.participants || '').trim(),
        titleHint: String(req.body?.titleHint || '').trim(),
        meetingDate: String(req.body?.meetingDate || '').trim(),
      });

      res.json({
        transcript: transcript.slice(0, 120000),
        ...minutes,
      });
    } catch (err) {
      console.error('Summarize error:', err);
      const { status, message } = getApiErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/meetings/translate', async (req: Request, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์' });
        return;
      }

      const direction = req.body?.direction === 'en_to_th' ? 'en_to_th' : 'th_to_en';
      const title = String(req.body?.title || '').trim();
      const summary = String(req.body?.summary || '').trim();
      const decisions = Array.isArray(req.body?.decisions)
        ? req.body.decisions.map((d: unknown) => String(d))
        : [];
      const tasks = Array.isArray(req.body?.tasks)
        ? req.body.tasks.map((t: unknown) => String(t))
        : [];

      const translateSchema = {
        type: Type.OBJECT,
        properties: {
          translatedTitle: { type: Type.STRING },
          translatedSummary: { type: Type.STRING },
          translatedDecisions: { type: Type.ARRAY, items: { type: Type.STRING } },
          translatedTasks: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['translatedTitle', 'translatedSummary', 'translatedDecisions', 'translatedTasks'],
      };

      const prompt =
        direction === 'th_to_en'
          ? `Translate these formal Thai meeting minutes into clear, professional corporate English. Preserve all structure, dates, names, and numbers.\nTitle: ${title}\nSummary:\n${summary}\nDecisions:\n${JSON.stringify(decisions)}\nAction Tasks:\n${JSON.stringify(tasks)}`
          : `Translate these English meeting minutes into formal, natural Thai corporate minutes (รายงานการประชุมภาษาไทย). Preserve all structure, dates, names, and numbers.\nTitle: ${title}\nSummary:\n${summary}\nDecisions:\n${JSON.stringify(decisions)}\nAction Tasks:\n${JSON.stringify(tasks)}`;

      const rawJson = await generateStructuredJson({
        contents: prompt,
        responseSchema: translateSchema,
        label: 'translate',
      });

      const parsed = JSON.parse(rawJson);
      res.json(parsed);
    } catch (err) {
      console.error('Translation error:', err);
      const { status, message } = getApiErrorStatusAndMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'ไม่พบเส้นทาง API ที่ร้องขอ' });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API middleware error:', err);
    if (err instanceof MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'ไฟล์เสียงมีขนาดเกิน 30 MB กรุณาเลือกขนาดแยกไฟล์เป็น 10 MB หรือ 5 MB',
        });
        return;
      }
      res.status(400).json({ error: `อัปโหลดไฟล์ไม่สำเร็จ: ${err.message}` });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: 'รูปแบบข้อมูลคำขอไม่ถูกต้อง (Invalid JSON)' });
      return;
    }
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : 500;
    const message = err instanceof Error ? err.message : 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์';
    res.status(status).json({ error: message });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api')) {
        res.status(404).json({ error: 'ไม่พบเส้นทาง API ที่ร้องขอ' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
