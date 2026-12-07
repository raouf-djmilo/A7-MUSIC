import { getExtractorRulesSync } from '../core/remoteRules';

export function getDefaultMobileHeaders(): Record<string, string> {
  const rules = getExtractorRulesSync();
  return {
    'User-Agent':
      rules.userAgents?.mobileSafari ||
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
    'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
  };
}

export function getDefaultDesktopHeaders(): Record<string, string> {
  const rules = getExtractorRulesSync();
  return {
    'User-Agent':
      rules.userAgents?.desktopChrome ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
  };
}

export async function fetchWithAbort(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 7500,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

export async function fetchJsonSafe(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 7000,
  externalSignal?: AbortSignal
): Promise<any | null> {
  try {
    const res = await fetchWithAbort(url, init, timeoutMs, externalSignal);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchTextSafe(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 7500,
  externalSignal?: AbortSignal
): Promise<string | null> {
  try {
    const res = await fetchWithAbort(url, init, timeoutMs, externalSignal);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

export function decodeHtmlEntities(input?: string | null): string {
  if (!input) return '';
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\\u002F/g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function safeShortHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
