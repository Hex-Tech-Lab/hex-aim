import { Receiver } from '@upstash/qstash';

/** QStash sends this header on every message it delivers. Headers.get() is case-insensitive. */
export const QSTASH_SIGNATURE_HEADER = 'Upstash-Signature';

/** QStash sends one id per message; every retry of that message carries the same id. Used as the replay-guard key. */
export const QSTASH_MESSAGE_ID_HEADER = 'Upstash-Message-Id';

export type QStashVerdict =
  | { ok: true }
  | { ok: false; status: 401; reason: 'missing_signature' | 'invalid_signature'; error: '401 Unauthorized' }
  | {
      ok: false;
      status: 500;
      reason: 'signing_keys_missing' | 'destination_url_missing';
      error: '500 Internal Server Error';
    };

interface QStashVerifyInput {
  /** Raw request body exactly as received. Must not be re-serialised. */
  body: string;
  /** Value of the Upstash-Signature header, or null when absent. */
  signature: string | null | undefined;
  currentSigningKey: string | undefined;
  nextSigningKey: string | undefined;
  /** The destination URL the message was published to (the JWT sub claim). Same value the publisher uses. */
  destinationUrl: string | undefined;
}

/**
 * Verifies a QStash delivery: the JWT signature under the current or next key, the body hash,
 * and the destination URL (sub claim) against the URL the publisher sends to.
 * Fails closed: missing header or any failed check yields 401; missing signing keys or destination URL
 * is a server misconfiguration and yields 500, so it is never mistaken for a valid request. Never throws.
 */
export async function verifyQStashRequest(input: QStashVerifyInput): Promise<QStashVerdict> {
  if (!input.currentSigningKey || !input.nextSigningKey) {
    return { ok: false, status: 500, reason: 'signing_keys_missing', error: '500 Internal Server Error' };
  }
  if (!input.destinationUrl) {
    return { ok: false, status: 500, reason: 'destination_url_missing', error: '500 Internal Server Error' };
  }
  if (!input.signature) {
    return { ok: false, status: 401, reason: 'missing_signature', error: '401 Unauthorized' };
  }
  const receiver = new Receiver({
    currentSigningKey: input.currentSigningKey,
    nextSigningKey: input.nextSigningKey,
  });
  try {
    await receiver.verify({ body: input.body, signature: input.signature, url: input.destinationUrl });
    return { ok: true };
  } catch {
    // SignatureError (bad JWT, body hash mismatch, sub mismatch) and any other SDK failure mean "not verified".
    return { ok: false, status: 401, reason: 'invalid_signature', error: '401 Unauthorized' };
  }
}
