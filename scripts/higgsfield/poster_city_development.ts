/**
 * Infographic poster, "How Our City Developed" (Grade 4 social studies), via Higgsfield.
 *
 * Model: ideogram/v4.0 (same model and input fields as clay_artwork.ts).
 * Prompt: docs/for_sharing/poster_prompt_city_development.md (whole file, trimmed).
 * Ideogram has no seed, negative prompt or DPI field, so the Midjourney flags are not used;
 * the border wording is in the positive prompt. Aspect 2:3 is the closest option to A4.
 *
 * Credentials: HF_CREDENTIALS in .env.local (key-id:key-secret). Never printed.
 * Run: node --env-file=.env.local scripts/higgsfield/poster_city_development.ts
 * Billable: one image per run.
 */
import { writeFile, readFile } from 'node:fs/promises';
import { config, higgsfield, NotEnoughCreditsError, AuthenticationError, ValidationError } from '@higgsfield/client/v2';

const MODEL = 'ideogram/v4.0';
const PROMPT_FILE = 'docs/for_sharing/poster_prompt_city_development.md';
const OUT_FILE = 'docs/for_sharing/poster_city_development_raw.png';

async function main(): Promise<number> {
  if (!process.env.HF_CREDENTIALS) {
    console.error('HF_CREDENTIALS is not set. Add it to .env.local (key-id:key-secret) and rerun. No request was sent.');
    return 2;
  }
  config({ credentials: process.env.HF_CREDENTIALS });

  const prompt = (await readFile(PROMPT_FILE, 'utf8')).trim();
  try {
    const result = await higgsfield.subscribe(MODEL, {
      input: { prompt, aspect_ratio: '2:3', rendering_speed: 'DEFAULT' },
      withPolling: true,
    });

    const status = String(result.status);
    if (status !== 'completed') {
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
