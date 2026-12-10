import { GoogleGenAI } from '@google/genai';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

/**
 * Shared server-side Gemini client utility.
 * Reads GEMINI_API_KEY exclusively from process.env on the server.
 */
export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error(
      'Server Gemini API key is not configured. Please check your API key in Settings > Secrets.'
    ) as Error & { status?: number };
    err.status = 500;
    throw err;
  }

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }

  return cachedClient;
}

/**
 * Executes an async Gemini API operation with graceful exponential backoff
 * on transient network or rate-limit errors.
 */
export async function withGeminiRetry<T>(
  operation: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 400
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err: any) {
      lastError = err;
      const status = Number(err?.status || err?.statusCode || 0);
      const isRetryable =
        status === 429 ||
        (status >= 500 && status < 600) ||
        err?.code === 'ECONNRESET' ||
        err?.code === 'ETIMEDOUT';

      if (!isRetryable || attempt === maxAttempts) {
        throw err;
      }

      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

/**
 * Formats upstream Gemini API errors into clean HTTP status codes and
 * user-friendly messages without masking failures.
 */
export function formatGeminiError(err: any): { status: number; message: string } {
  const rawStatus = Number(err?.status || err?.statusCode || 0);
  const rawMsg = String(err?.message || 'Gemini API request failed');

  if (rawStatus === 400 || rawMsg.includes('API_KEY_INVALID')) {
    return {
      status: 400,
      message: 'Invalid Gemini API request or key. Please verify your API key in Settings > Secrets.',
    };
  }
  if (rawStatus === 403 || rawMsg.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      message: 'Gemini API permission denied. Please check your API key in Settings > Secrets.',
    };
  }
  if (rawStatus === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Gemini API rate limit or quota reached. Please try again shortly or check your API key tier in Settings > Secrets.',
    };
  }
  if (rawStatus >= 400 && rawStatus < 600) {
    return { status: rawStatus, message: rawMsg };
  }
  return { status: 500, message: rawMsg };
}
