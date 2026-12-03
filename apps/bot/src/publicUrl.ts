import { SettingsManager } from '@hex-aim/core';

/**
 * Public origin for every link the bot sends (settings key `public.base_url`).
 * No domain is written in bot code. An empty value throws, so a misconfigured link can never ship silently.
 */
export function publicBaseUrl(): string {
  const base = (SettingsManager.getInstance().get<string>('public.base_url') ?? '').trim().replace(/\/+$/, '');
  if (base === '') {
    throw new Error('public.base_url is not configured: set PUBLIC_BASE_URL or the settings registry value');
  }
  return base;
}

/** Absolute public URL for a path, for example publicUrl('/sprint/preview?student=...'). */
export function publicUrl(path: string): string {
  return `${publicBaseUrl()}${path}`;
}
