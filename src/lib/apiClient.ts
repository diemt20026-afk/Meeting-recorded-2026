function extractHtmlTitle(html: string): string | null {
  const match = html.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
  return match?.[1]?.trim() || null;
}

function isHtmlBody(trimmed: string, contentType: string | null): boolean {
  const lowerType = (contentType || '').toLowerCase();
  if (lowerType.includes('text/html')) return true;
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<HTML')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function parseApiJsonResponse<T>(
  response: Response,
  fallbackError: string
): Promise<T> {
  const rawText = await response.text();
  const trimmed = rawText.trim();
  const contentType = response.headers.get('content-type');

  if (isHtmlBody(trimmed, contentType)) {
    const title = extractHtmlTitle(trimmed);
    const titleHint = title ? ` [${title}]` : '';

    if (response.status === 413) {
      throw new Error(
        'ไฟล์เสียงมีขนาดใหญ่เกินขีดจำกัดของเซิร์ฟเวอร์ กรุณาเลือกขนาดแยกไฟล์เป็น 10 MB หรือ 5 MB แล้วลองใหม่อีกครั้ง'
      );
    }
    if (response.status === 401 || response.status === 403 || response.redirected) {
      throw new Error(
        `เซสชันการเข้าถึงหมดอายุหรือถูกปฏิเสธ (HTTP ${response.status}${titleHint}) กรุณารีเฟรชหน้าเว็บแล้วลองใหม่อีกครั้ง`
      );
    }
    if (response.status === 502 || response.status === 504 || response.status === 408) {
      throw new Error(
        `เซิร์ฟเวอร์ใช้เวลาประมวลผลนานเกินกำหนด (HTTP ${response.status}${titleHint}) กรุณาเลือกขนาดแยกไฟล์ให้เล็กลง (เช่น 5 MB) แล้วลองใหม่อีกครั้ง`
      );
    }
    if (response.status === 503) {
      throw new Error(
        `เซิร์ฟเวอร์กำลังเริ่มต้นใหม่หรือหนาแน่นชั่วคราว (HTTP 503${titleHint}) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง`
      );
    }
    if (response.status === 200 || response.status === 404 || response.status === 405) {
      throw new Error(
        `ไม่สามารถติดต่อบริการ API หลังบ้านได้ (HTTP ${response.status}${titleHint}) กรุณารีเฟรชหน้าเว็บหรือตรวจสอบว่าแอปทำงานผ่านเซิร์ฟเวอร์เต็มรูปแบบ`
      );
    }
    throw new Error(
      `เซิร์ฟเวอร์ส่งหน้าเว็บกลับมาแทนข้อมูล JSON (HTTP ${response.status}${titleHint}) กรุณารีเฟรชหน้าเว็บแล้วลองใหม่อีกครั้ง`
    );
  }

  let parsed: unknown = null;
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(
        `เซิร์ฟเวอร์ส่งข้อมูลผิดรูปแบบ (HTTP ${response.status}) กรุณาลองใหม่อีกครั้ง`
      );
    }
  }

  if (!response.ok) {
    const errMsg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `${fallbackError} (HTTP ${response.status})`;
    throw new Error(errMsg);
  }

  return parsed as T;
}

export async function fetchApiJson<T>(
  input: string,
  init: RequestInit,
  fallbackError: string
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const requestInit: RequestInit = {
    ...init,
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
  };

  let lastResponse: Response | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(input, requestInit);
      lastResponse = response;

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const isTransientGateway =
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;
      const isHtmlRetryable = contentType.includes('text/html') && isTransientGateway;

      if (attempt < 2 && isHtmlRetryable) {
        await sleep(1500);
        continue;
      }

      return await parseApiJsonResponse<T>(response, fallbackError);
    } catch (err) {
      if (attempt < 2 && err instanceof TypeError && !lastResponse) {
        await sleep(1200);
        continue;
      }
      throw err;
    }
  }

  throw new Error(fallbackError);
}
