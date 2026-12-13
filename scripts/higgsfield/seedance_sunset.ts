/**
 * Seedance 2.5 text-to-video: "A cinematic scene at sunset", 5 s, 720p, 16:9.
 *
 * Credentials: HF_CREDENTIALS in .env.local, format key-id:key-secret. The key is read at runtime
 * by the SDK and is never printed or logged here.
 *
 * Run (Node 24 loads .env.local itself, and runs TypeScript natively):
 *   node --env-file=.env.local scripts/higgsfield/seedance_sunset.ts
 *
 * This makes a billable generation request.
 */
import { config, higgsfield, NotEnoughCreditsError, AuthenticationError, ValidationError } from '@higgsfield/client/v2';

const MODEL = 'bytedance/seedance-2.5/text-to-video';

async function main(): Promise<number> {
  if (!process.env.HF_CREDENTIALS) {
    console.error('HF_CREDENTIALS is not set. Add it to .env.local (key-id:key-secret) and rerun.');
    return 2;
  }

  // Passes the value to the SDK without echoing it.
  config({ credentials: process.env.HF_CREDENTIALS });

  try {
    const result = await higgsfield.subscribe(MODEL, {
      input: {
        prompt: 'A cinematic scene at sunset',
        duration: 5,
        resolution: '720p',
        aspect_ratio: '16:9',
        draft: false,
        output_format: 'mp4',
      },
      withPolling: true,
    });

    const status = String(result.status);
    if (status === 'completed' && result.video?.url) {
      console.log(`COMPLETED request_id=${result.request_id}`);
      console.log(`VIDEO_URL ${result.video.url}`);
      return 0;
    }
    if (status === 'nsfw') {
      console.error(`MODERATED request_id=${result.request_id}: the provider rejected the prompt or output. No video was produced.`);
      return 1;
    }
    if (status === 'canceled') {
      console.error(`CANCELED request_id=${result.request_id}: the request was canceled. No video was produced.`);
      return 1;
    }
    if (status === 'failed') {
      console.error(`FAILED request_id=${result.request_id}: the generation failed. No video was produced.`);
      return 1;
    }
    console.error(`UNEXPECTED status=${status} request_id=${result.request_id}: no video URL returned.`);
    return 1;
  } catch (err) {
    if (err instanceof AuthenticationError) {
      console.error('Authentication failed: check the key in HF_CREDENTIALS.');
    } else if (err instanceof NotEnoughCreditsError) {
      console.error('Not enough credits on the Higgsfield account.');
    } else if (err instanceof ValidationError) {
      console.error(`Input rejected by the API: ${err.message}`);
    } else {
      console.error(`Request error: ${err instanceof Error ? err.message : String(err)}`);
    }
    return 1;
  }
}

main().then((code) => {
  process.exitCode = code;
});
