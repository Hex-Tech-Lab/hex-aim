# Plan: QStash replay guard on /jobs/process-assessment

Date: 2026-12-12 (Cairo). Branch: fix/qstash-on-ack. Decision: D13 (hex-expan docs/decisions/DECISIONS_2026-12-12.md).

1. Header verified: `Upstash-Message-Id` is listed in the QStash receiving docs (Context7 /websites/upstash_qstash, "Receiving Messages > Headers"). Same id on retries.
2. Redis claim: `redis.set(key, value, { nx: true, ex: ttl })` (Context7 /websites/upstash_redis, SET). Returns "OK" or null. Pattern copied from recordFileHashAtomic.
3. Port (IStoragePort): claimQStashDelivery(id, ttl) returns claimed or state pending|done; completeQStashDelivery(id, ttl) writes done; releaseQStashDelivery(id) deletes.
4. Route order: verify signature, then header missing -> 400, then ttl read from registry key qstash.replay.ttl_seconds (missing or invalid -> 500, logged), then claim.
5. Claim new: run job. Job throws: release and return 500 so QStash retries. Job ok: mark done, return 200.
6. Claim exists and state done: return 200 {ok:true, duplicate:true}, no processing.
7. Claim exists and state pending (first attempt in flight): return 409 Conflict so QStash retries later. Added beyond the brief, because a 200 here would ack a delivery whose first attempt has not succeeded.
8. Implementers: UpstashRedis (Redis keys), InMemory (Map with expiry), GitState (process-local Map, documented limit).
9. Tests: new apps/bot/test/qstashReplay.test.ts with processAssessmentJob mocked. Existing fixtures that send a valid signature gain the header.
10. Gates: apps/bot pnpm test and tsc; packages/core and packages/adapters pnpm test. Commit on fix/qstash-on-ack, no push.

Page 1/1
