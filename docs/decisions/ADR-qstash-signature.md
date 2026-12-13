# ADR: verify QStash signatures on the job route

Date: 12 Dec 2026, Cairo. Status: decided (option A). Branch: fix/qstash-signature-verify (commit d05c748). Not yet merged.

## Problem

POST /jobs/process-assessment (apps/bot/src/worker.ts) parses the request body and runs the assessment job with no signature check. Any caller that knows the URL can enqueue work. Verified in code on origin/master (worker.ts line 626).

## Industry norm

Verify the QStash delivery signature (Upstash-Signature header) with the official SDK verifier, against the request body and URL, with the current and next signing keys, and fail closed on any failure.

## Options

A. Official SDK Receiver (`Receiver.verify` from @upstash/qstash), keys from the Worker environment, 401 on failure.
- Why yes: official SDK, maintained upstream; small change; tests pass (SDK-based tests included).
- Why no: needs QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY and AIM_WORKER_URL on the Worker; until then the route returns 500 and QStash retries fail.
- Current state: unsigned on master.
- Specific change: commit d05c748 on fix/qstash-signature-verify (verifies the destination URL, rejects unsigned or invalid requests).

B. The verifier already on the feature branch (verifyQStashDelivery in feat/registry-no-hardcode).
- Why yes: already written, part of a larger branch.
- Why no: a hand-written path rather than the SDK; it lives in the 113-file branch, so it cannot ship alone without that branch.
- Verdict: reject for wave 1; the feature branch removes its copy in wave 2.

C. Both verifiers.
- Why no: two implementations to keep in sync. Verdict: reject.

## Decision

Option A. Merge in wave 1 after the founder sets the three Worker values. Wave 2 removes the feature branch's verifier.

## Consequences

- Until the secrets are set, the job route returns 500 and QStash retries. Set the secrets before merging.
- The SDK call and its version are recorded in docs/adr-note-qstash-signature.md on the branch.
