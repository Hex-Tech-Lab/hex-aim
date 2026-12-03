import { Receiver } from '@upstash/qstash';

export interface QStashSigningKeys {
  currentSigningKey?: string;
  nextSigningKey?: string;
}

/**
 * Checks that a job delivery came from QStash, using the Upstash-Signature header (the SDK's own Receiver).
 * Fails closed: a missing key, a missing signature, or a bad signature all return false.
 */
export async function verifyQStashDelivery(
  signature: string | null,
  rawBody: string,
  url: string,
  keys: QStashSigningKeys,
): Promise<boolean> {
  if (!keys.currentSigningKey || !signature) return false;
  // The SDK needs both keys. With no rotation key set, the current key stands in for the next one (same secret, same check).
  const receiver = new Receiver({
    currentSigningKey: keys.currentSigningKey,
    nextSigningKey: keys.nextSigningKey || keys.currentSigningKey,
  });
  try {
    return await receiver.verify({ signature, body: rawBody, url });
  } catch (err) {
    console.error('[QStashDelivery] job delivery signature did not verify:', err instanceof Error ? err.message : err);
    return false;
  }
}
