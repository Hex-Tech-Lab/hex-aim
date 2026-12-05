import type { IStoragePort, IPendingIntakeStore } from '@hex-aim/types';
import { InMemoryStorageAdapter } from '@hex-aim/adapters';
import { SettingsManager } from '@hex-aim/core';

/**
 * Held-intake helpers (ADR-006). A held intake waits for a parent's choice of child.
 */

const TOKEN_PLACEHOLDER = '{TELEGRAM_BOT_TOKEN}';

/** Narrows the storage port to the held-intake port, failing loudly when the adapter cannot hold intakes. */
export function pendingIntakeStore(storage: IStoragePort): IStoragePort & IPendingIntakeStore {
  const candidate = storage as Partial<IPendingIntakeStore>;
  if (
    typeof candidate.savePendingIntake !== 'function' ||
    typeof candidate.getPendingIntake !== 'function' ||
    typeof candidate.claimPendingIntake !== 'function' ||
    typeof candidate.releaseFileHash !== 'function'
  ) {
    throw new Error('Storage adapter cannot hold pending intakes (IPendingIntakeStore is not implemented)');
  }
  if (storage instanceof InMemoryStorageAdapter && SettingsManager.getInstance().get<boolean>('intake.require_persistent_storage', true)) {
    throw new Error('Held intakes need persistent storage (Upstash). The in-memory adapter is per isolate, so a later tap would find nothing');
  }
  return storage as IStoragePort & IPendingIntakeStore;
}

/**
 * A held or rejected intake was never stored, so its photos must not count as duplicates when the parent resends them.
 * Fingerprints are only released for intakes that were not stored.
 */
export async function releaseHeldFingerprints(
  storage: IStoragePort,
  guardianId: string,
  fingerprints: string[] | undefined,
): Promise<void> {
  if (!fingerprints || fingerprints.length === 0) return;
  const releaser = storage as IStoragePort & Partial<Pick<IPendingIntakeStore, 'releaseFileHash'>>;
  if (typeof releaser.releaseFileHash !== 'function') {
    throw new Error('Storage adapter cannot release duplicate marks (releaseFileHash is not implemented)');
  }
  for (const fingerprint of fingerprints) {
    if (fingerprint) await releaser.releaseFileHash(guardianId, fingerprint);
  }
}

/** Telegram file URLs carry the bot token in the path. It is never stored: a placeholder takes its place. */
export function restoreBotToken(url: string, token: string): string {
  if (url.includes(TOKEN_PLACEHOLDER) && !token) {
    throw new Error('Cannot restore a Telegram file URL: the bot token is not configured');
  }
  return url.split(`/file/bot${TOKEN_PLACEHOLDER}/`).join(`/file/bot${token}/`);
}

export function redactBotToken(url: string, token: string): string {
  return token ? url.split(`/file/bot${token}/`).join(`/file/bot${TOKEN_PLACEHOLDER}/`) : url;
}
