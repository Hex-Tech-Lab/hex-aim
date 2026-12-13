/**
 * Clay artwork for the A4 infographic (text-free background, text is set in the layout later).
 *
 * Model: ideogram/v4.0 (verified against the live API reference, 2026-11-15).
 * Input fields used: prompt, aspect_ratio, rendering_speed. The schema has no seed, resolution
 * or DPI field, so the seed 19711030 cannot be set here; output size is fixed locally afterwards.
 * aspect_ratio 2:3 is the closest supported option to A4 (1:√2): 0.667 against 0.707.
 *
 * Credentials: HF_CREDENTIALS in .env.local (key-id:key-secret). Never printed.
 * Run: node --env-file=.env.local scripts/higgsfield/clay_artwork.ts
 * Billable: one image per run.
 */
import { writeFile, readFile } from 'node:fs/promises';
import { config, higgsfield, NotEnoughCreditsError, AuthenticationError, ValidationError } from '@higgsfield/client/v2';

const MODEL = 'ideogram/v4.0';
const PROMPT_FILE = 'docs/for_sharing/clay_infographic_prompt.md';
const OUT_FILE = 'docs/for_sharing/clay_artwork_raw.png';

/** Reads the master prompt block between "## Master prompt" and the next heading. */
async function masterPrompt(): Promise<string> {
  const md = await readFile(PROMPT_FILE, 'utf8');
  const start = md.indexOf('## Master prompt');
  if (start < 0) throw new Error(`no "## Master prompt" section in ${PROMPT_FILE}`);
  const body = md.slice(start).split('\n').slice(1).join('\n');
  const end = body.indexOf('\n## ');
  return (end < 0 ? body : body.slice(0, end)).trim().split('\n').find((l) => l.trim().length > 0)!.trim();
}

async function main(): Promise<number> {
  if (!process.env.HF_CREDENTIALS) {
    console.error('HF_CREDENTIALS is not set. Add it to .env.local (key-id:key-secret) and rerun. No request was sent.');
    return 2;
  }
  config({ credentials: process.env.HF_CREDENTIALS });

  const prompt = await masterPrompt();
  try {
    const result = await higgsfield.subscribe(MODEL, {
      input: { prompt, aspect_ratio: '2:3', rendering_speed: 'DEFAULT' },
      withPolling: true,
    });

    const status = String(result.status);
    if (status !== 'completed') {
      // The repo's scripts do not separate canceled from nsfw. Log the raw status for a real run.
      console.error(`NOT COMPLETED status=${status} request_id=${result.request_id}. No image was saved.`);
      return 1;
    }
    const url = (result as { images?: Array<{ url: string }> }).images?.[0]?.url;
    if (!url) {
      console.error(`COMPLETED but no image URL. Result fields: ${Object.keys(result).join(', ')}`);
      return 1;
    }
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`image download HTTP ${res.status}`);
    await writeFile(OUT_FILE, Buffer.from(await res.arrayBuffer()));
    console.log(`COMPLETED request_id=${result.request_id}`);
    console.log(`SAVED ${OUT_FILE}`);
    return 0;
  } catch (err) {
    if (err instanceof AuthenticationError) console.error('Authentication failed: check HF_CREDENTIALS.');
    else if (err instanceof NotEnoughCreditsError) console.error('Not enough credits on the Higgsfield account.');
    else if (err instanceof ValidationError) console.error(`Input rejected: ${err.message}`);
    else console.error(`request failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

main().then((code) => {
  process.exitCode = code;
});
