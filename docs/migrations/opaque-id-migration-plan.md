# Opaque Student ID Migration Plan (ADR-006)

**Status: PLAN ONLY. Not executed. No Redis connection was made. No production write.**
**Owner:** founder approval required before any step marked APPLY.
**Depends on:** `feat/opaque-student-ids` (step 1 code), ADR-006, and the private student registry.

This plan moves stored data from name-based student identifiers to opaque `stu_` IDs. The code on the branch reads only opaque IDs, so the data must move before, or together with, the code deploy. Until then the console fails loudly, by design.

---

## 1. Blockers (all must be true before any dry run against live data)

| # | Blocker | Owner | How verified |
|---|---|---|---|
| B1 | Private registry provisioned outside the repo, with one entry per student and a generated opaque ID | Founder | `STUDENT_REGISTRY_JSON` (or `STUDENT_REGISTRY_PATH`) loads without error on a private machine |
| B2 | Private legacy-to-opaque map written (JSON, private repo only) | Founder, script | Map has one entry per legacy identifier found in the dry run; no entry is missing |
| B3 | Upstash backup taken and restore tested on a copy | Founder | Backup ID recorded in the private ledger |
| B4 | Branch built and tested at its HEAD | Agent | `pnpm -r run build` exit 0 and `pnpm -r run test` exit 0 |
| B5 | Written go decision recorded in the private agent ledger | Founder | Ledger line with `state: "done"` for the approval task |

Nothing in this plan moves data until B1 to B5 are recorded.

---

## 2. Key inventory (from code)

Discovered by reading the storage adapter and every `redisKey(...)` caller. Key names are shown with a placeholder for the legacy identifier (`{legacy}`); the real identifiers are in the private map.

| # | Key pattern | Source | Carries a legacy student ID in | Action |
|---|---|---|---|---|
| K1 | `student:{legacy}` | `UpstashRedisStorageAdapter.saveStudent/getStudent` | key and value (`id`, `name`) | Rename key to `student:{opaque}`. Rewrite `id` to opaque, set `name` to the registry display name. |
| K2 | `students:index` (SET) | `saveStudent` / `listStudents` | members | `SREM {legacy}`, `SADD {opaque}`. |
| K3 | `assessments:{legacy}` | `saveAssessment` / `getStudentAssessments` | key; `studentId` in each submission; `id` may embed the legacy token | Rename key. Rewrite `studentId`. Rewrite any `id` containing the legacy token (replace the token with the opaque ID). |
| K4 | `gaps:{legacy}` | `saveStudentGaps` / `getStudentGaps` | key; `studentId` in each gap | Rename key. Rewrite `studentId` in each gap. |
| K5 | `sprint:{sprintId}` | `saveSprint` | value `studentId`; `sprintId` may embed the legacy token | Rewrite key and value where the token appears. |
| K6 | `guide:{guideId}` | `saveGuide` | value `studentId`; `guideId` may embed the legacy token | Same as K5. |
| K7 | `guardian:{id}` | `saveGuardian` | value `studentIds[]` | Rewrite array entries. Guardian key itself is unchanged. |
| K8 | `family:{familyId}`, `family_by_chat:{chatId}` | `saveFamily` | value student list | Rewrite student references. `family_by_chat` is unchanged. |
| K9 | `lms:progress` (single JSON value) | `getLmsProgress` / `saveLmsProgress` | **schema**: one field per child in each `records[]` entry, and one key per child in `subjectProgress[subject]` | **Schema transform** (see section 4). Records move to `scores: { [opaque]: [score, total] }`. |
| K10 | `canonical:master:{id}`, `canonical:index:*` | `saveCanonicalMaster` | no student ID (school, year, subject, week) | No change. Verify in the dry run. |
| K11 | `strikes:{guardianId}`, `seen_files:{guardianId}:{hash}`, `intake_batch:*`, `intake_last_seen:*` | intake and dedupe | guardian IDs and hashes, not student IDs | No change. Verify in the dry run. |
| K12 | `chat_history:{chatId}`, `bot_messages:{chatId}`, `user_lang:{chatId}`, `instructions:*` | bot handlers | chat IDs only | No change. Verify in the dry run. |

Engine demo data (`CognitiveDecayEngine`, `GenerativeMockEngine`, `TeacherPortalEngine`, `AssessmentArchiveEngine`) is seeded in memory from the registry. It is not stored in Redis and needs no migration.

The storage prefix (`redis.prefix`) is empty by default, so keys are written without a prefix. The dry run must confirm the prefix in effect before scanning.

---

## 3. Legacy-to-opaque map

- One row per legacy identifier. Format: JSON object `{ "<legacy identifier>": "stu_<12 base32>" }`.
- Stored only in the private repository. Never committed to the public repository.
- Opaque IDs are generated once with `generateOpaqueStudentId()` (ADR-006) on a private machine, then copied into the private registry. The map and the registry must agree; the dry run checks this.
- A legacy identifier found in the data but missing from the map stops the migration (no guessing).

---

## 4. LMS record schema transform (K9)

Input record (legacy):
```json
{ "subject": "...", "item": "...", "date": "YYYY-MM-DD", "kind": "quiz", "<legacy-1>": [9, 10], "<legacy-2>": [8, 10] }
```
Output record (new):
```json
{ "subject": "...", "item": "...", "date": "YYYY-MM-DD", "kind": "quiz", "scores": { "stu_...1": [9, 10], "stu_...2": [8, 10] } }
```
Rules:
1. For each legacy child field, look up the opaque ID in the map. Unknown field: stop.
2. `subjectProgress[subject]` keys are rewritten the same way.
3. Records with no field for a child get no entry in `scores`. Do not invent zeros.
4. The transform is a pure function. It must have a unit test before the dry run (listed as G4).

---

## 5. Dry-run procedure (read-only)

Read-only. Writes only a plan file, to a private path, using write-to-temp then `os.replace`.

1. Confirm the environment: registry loads, map loads, `redis.prefix` value recorded, target is the intended database.
2. For each key family in section 2, scan with `SCAN` and a `MATCH` pattern and a bounded `COUNT`. Do not use `KEYS` against production.
3. For each key: record `TYPE`, size, and whether it contains a legacy identifier (key or value). Do not print values to a shared log.
4. Build the plan: for each key, the target key and the transformed value (in memory, or as a hash of the transformed value).
5. Check: every legacy identifier found is in the map; no two legacy keys map to the same target; K10 to K12 contain no legacy identifiers.
6. Write the plan file (private path) and a summary: counts per family, counts of rewrites, counts of unmapped identifiers (must be 0).
7. Stop. No write to Redis in the dry run.

---

## 6. Apply procedure (APPLY: requires B1 to B5 and written approval)

1. Take an Upstash backup and record its ID (B3).
2. **Write new keys first, leave legacy keys in place (copy phase).** For each planned row: write the transformed value to the target key; `SADD` to `students:index` where applicable.
3. **Dual-read window (ADR-001 Phase 1).** Deploy the branch. The code reads opaque IDs. Legacy keys stay readable for the soak period.
4. **Verify (section 8, G6).**
5. **Soak.** Keep both key sets for the soak period. Sentry is watched for `UnknownStudentError`.
6. **Retire legacy keys (ADR-001 Phase 2 pattern).** Set a 7-day `EXPIRE` on each legacy key rather than deleting it. `SREM` legacy members from `students:index`. Delete after the expiry window only with a second written approval.

---

## 7. Rollback procedure

| Stage | Rollback |
|---|---|
| Copy phase (step 2) | Delete the new keys listed in the plan file. Legacy keys are untouched, so the previous deploy keeps working. |
| After deploy, during soak | Redeploy the previous build (Vercel instant rollback). Legacy keys still exist, so reads succeed. |
| After legacy keys expire | Restore from the backup in B3 on a copy first, verify, then restore to production with a written approval. |

The apply step is idempotent: re-running it writes the same target keys from the same plan.

---

## 8. Go / no-go checks

**GO** only when every item below passes. Any failure is **NO-GO**.

| Check | Test | Pass condition |
|---|---|---|
| G1 | Dry-run plan: unmapped legacy identifiers | 0 |
| G2 | Dry-run plan: scanned count vs planned count, per family | equal for every family |
| G3 | Registry: every opaque ID in the map has a display name and a covering enrolment for today | 100% |
| G4 | Unit test for the K9 transform (section 4): round-trip and unknown-field stop | passes |
| G5 | Branch HEAD: `pnpm -r run build` and `pnpm -r run test` | both exit 0 |
| G6 | Staging read-check after copy: opaque mastery route returns 200 with the registry display name; legacy route returns 404 Not Found after cutover | both hold |
| G7 | Sentry, 24-hour soak: no `UnknownStudentError` from a valid opaque ID | 0 |
| G8 | Backup restore tested on a copy | restored counts match |
| G9 | Written approval recorded in the private ledger | present |
| G10 | Public repo scan after merge: no child names in runtime code or tests | 0 matches |

---

## 9. Pre-deploy configuration

- `STUDENT_REGISTRY_JSON` (or `STUDENT_REGISTRY_PATH`) must be set in the deployment environment **before** the branch is deployed. Without it the console fails loudly on first use (`StudentRegistryError`).
- The registry file and the legacy map are never committed. If a local file is used, its name is added to `.gitignore`.
- Do not paste registry contents into chat, tickets, or logs.

---

## 10. Out of scope for this migration

- The school identifier `asten-college` (settings default, static routes, Vercel rewrites, several engines). It identifies a school, not a child. Track separately.
- Step 2 (history rewrite) removes names from old commits. It is a separate task and must not run before this migration is complete.
- Three legacy generator scripts with child-specific content (`scripts/`) are not migrated. They belong in the private repository.
