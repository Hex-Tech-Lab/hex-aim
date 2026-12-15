import { Redis } from '@upstash/redis';
import { dedupeAssessments } from '@hex-aim/core';
import type {
  LmsSnapshot,
  IStoragePort,
  QStashDeliveryClaim,
  Student,
  Guardian,
  AssessmentSubmission,
  CanonicalAssessmentMaster,
  CognitiveGap,
  RemediationSprint,
  CoachingGuide,
  TrendDataPoint,
  GuardianStrikeRecord
} from '@hex-aim/types';

export interface UpstashRedisConfig {
  url: string;
  token: string;
  prefix?: string;
}


/** Claim value while an attempt is in flight: 'pending:<owner>'. */
function pendingValue(owner: string): string {
  return `pending:${owner}`;
}
const COMPLETE_IF_OWNER =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], 'done', 'EX', ARGV[2]) return 1 end return 0";
const RELEASE_IF_OWNER =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
/**
 * Compare-and-delete for a recorded upload: deletes only when the stored record's ISO timestamp is at or
 * before ARGV[1]. ISO-8601 UTC strings of one format sort as text, so a plain string compare is enough.
 */
const FORGET_IF_RECORDED_NOT_AFTER =
  "local v = redis.call('GET', KEYS[1]) if not v then return 0 end " +
  "local ts = string.match(v, '\"timestamp\"%s*:%s*\"([^\"]*)\"') " +
  "if ts and ts <= ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

export class UpstashRedisStorageAdapter implements IStoragePort {
  private redis: Redis;
  private prefix: string;

  constructor(config: UpstashRedisConfig) {
    this.prefix = config.prefix ?? '';
    this.redis = new Redis({
      url: config.url,
      token: config.token,
    });
  }

  private k(subKey: string): string {
    return `${this.prefix}${subKey}`;
  }

  public async getLmsProgress(): Promise<LmsSnapshot | null> {
    return await this.redis.get<LmsSnapshot>(this.k('lms:progress'));
  }

  public async saveLmsProgress(snapshot: LmsSnapshot): Promise<void> {
    await this.redis.set(this.k('lms:progress'), snapshot);
  }

  public async getStudent(id: string): Promise<Student | null> {
    return await this.redis.get<Student>(this.k(`student:${id}`));
  }

  public async saveStudent(student: Student): Promise<void> {
    await this.redis.set(this.k(`student:${student.id}`), student);
    await this.redis.sadd(this.k('students:index'), student.id);
  }

  public async listStudents(schoolId?: string, yearGroup?: string): Promise<Student[]> {
    const ids = await this.redis.smembers(this.k('students:index'));
    if (!ids || ids.length === 0) return [];

    const keys = ids.map(id => this.k(`student:${id}`));
    const students: Student[] = [];
    
    // Fetch in batches if necessary
    for (const key of keys) {
      const s = await this.redis.get<Student>(key);
      if (s) {
        if (schoolId && s.schoolId !== schoolId) continue;
        if (yearGroup && s.yearGroup !== yearGroup) continue;
        students.push(s);
      }
    }
    return students;
  }

  public async getGuardian(id: string): Promise<Guardian | null> {
    return await this.redis.get<Guardian>(this.k(`guardian:${id}`));
  }

  public async getGuardianByChatId(chatId: string): Promise<Guardian | null> {
    const guardianId = await this.redis.get<string>(this.k(`guardian_by_chat:${chatId}`));
    if (!guardianId) return null;
    return await this.getGuardian(guardianId);
  }

  public async saveGuardian(guardian: Guardian): Promise<void> {
    await this.redis.set(this.k(`guardian:${guardian.id}`), guardian);
    await this.redis.set(this.k(`guardian_by_chat:${guardian.chatId}`), guardian.id);
  }

  public async saveAssessment(submission: AssessmentSubmission): Promise<void> {
    const key = this.k(`assessments:${submission.studentId}`);
    const existing = (await this.redis.get<AssessmentSubmission[]>(key)) || [];
    // A re-processed photo is the same test: merge it instead of storing a copy.
    await this.redis.set(key, dedupeAssessments([...existing, submission]));
  }

  public async getStudentAssessments(studentId: string, subjectId?: string): Promise<AssessmentSubmission[]> {
    const list = (await this.redis.get<AssessmentSubmission[]>(this.k(`assessments:${studentId}`))) || [];
    if (subjectId) {
      return list.filter(a => a.subjectId === subjectId);
    }
    return list;
  }

  public async saveCanonicalMaster(master: CanonicalAssessmentMaster): Promise<void> {
    const masterKey = this.k(`canonical:master:${master.id}`);
    const indexKey = this.k(
      `canonical:index:${master.schoolId.toLowerCase().trim()}:${master.yearGroup.toUpperCase().trim()}:${master.subjectId.toLowerCase().trim()}:w${master.termWeek}`
    );
    await this.redis.set(masterKey, master);
    await this.redis.set(indexKey, master.id);
  }

  public async getCanonicalMaster(id: string): Promise<CanonicalAssessmentMaster | null> {
    return await this.redis.get<CanonicalAssessmentMaster>(this.k(`canonical:master:${id}`));
  }

  public async findCanonicalMaster(
    schoolId: string,
    yearGroup: string,
    subjectId: string,
    termWeek: number
  ): Promise<CanonicalAssessmentMaster | null> {
    const indexKey = this.k(
      `canonical:index:${schoolId.toLowerCase().trim()}:${yearGroup.toUpperCase().trim()}:${subjectId.toLowerCase().trim()}:w${termWeek}`
    );
    const masterId = await this.redis.get<string>(indexKey);
    if (!masterId) return null;
    return await this.getCanonicalMaster(masterId);
  }

  public async getStudentGaps(studentId: string): Promise<CognitiveGap[]> {
    return (await this.redis.get<CognitiveGap[]>(this.k(`gaps:${studentId}`))) || [];
  }

  public async saveStudentGaps(studentId: string, gaps: CognitiveGap[]): Promise<void> {
    await this.redis.set(this.k(`gaps:${studentId}`), gaps);
  }

  public async saveRemediationSprint(sprint: RemediationSprint): Promise<void> {
    await this.redis.set(this.k(`sprint:${sprint.id}`), sprint);
  }

  public async getRemediationSprint(id: string): Promise<RemediationSprint | null> {
    return await this.redis.get<RemediationSprint>(this.k(`sprint:${id}`));
  }

  public async saveCoachingGuide(guide: CoachingGuide): Promise<void> {
    await this.redis.set(this.k(`guide:${guide.id}`), guide);
  }

  public async getCoachingGuide(id: string): Promise<CoachingGuide | null> {
    return await this.redis.get<CoachingGuide>(this.k(`guide:${id}`));
  }

  public async getTrends(studentId: string, subjectId?: string): Promise<TrendDataPoint[]> {
    const assessments = await this.getStudentAssessments(studentId, subjectId);
    const gaps = await this.getStudentGaps(studentId);
    const activeGapCount = gaps.filter(g => g.status === 'active_priority').length;
    const resolvedGapCount = gaps.filter(g => g.status === 'resolved').length;

    return assessments.map(a => ({
      date: a.date,
      weekNumber: a.termWeek,
      subjectId: a.subjectId,
      percentageScore: a.percentage,
      activeGapCount,
      resolvedGapCount,
    }));
  }

  public async getGuardianStrikes(guardianId: string): Promise<GuardianStrikeRecord | null> {
    return await this.redis.get<GuardianStrikeRecord>(this.k(`strikes:${guardianId}`));
  }

  public async saveGuardianStrikes(record: GuardianStrikeRecord): Promise<void> {
    await this.redis.set(this.k(`strikes:${record.guardianId}`), record);
  }

  public async hasSeenFileHash(guardianId: string, hash: string): Promise<boolean> {
    const exists = await this.redis.exists(this.k(`seen_files:${guardianId}:${hash}`));
    return exists === 1;
  }

  /**
   * Atomic Check-and-Record (Anti-Race Condition / TOCTOU Guard):
   * Uses Redis SET ... NX (Not Exists) to atomically acquire the file hash lock.
   * Returns true if newly recorded, false if already seen by a concurrent request.
   */
  public async recordFileHashAtomic(
    guardianId: string,
    hash: string,
    metadata: { filename?: string; sprintId?: string; timestamp: string },
    ttlSeconds = 86400
  ): Promise<boolean> {
    const res = await this.redis.set(
      this.k(`seen_files:${guardianId}:${hash}`),
      metadata,
      { nx: true, ex: ttlSeconds }
    );
    return res !== null;
  }

  /**
   * QStash replay guard. SET ... NX EX claims the Upstash-Message-Id atomically (same pattern as
   * recordFileHashAtomic). When the claim already exists, reads its state so the caller can tell a
   * finished delivery (duplicate) from one still in flight.
   */
  /** Redis SET NX is atomic and shared by every instance. */
  public readonly atomicClaims = true;

  public async claimQStashDelivery(messageId: string, ttlSeconds: number, owner: string): Promise<QStashDeliveryClaim> {
    const key = this.k(`qstash_delivery:${messageId}`);
    const res = await this.redis.set(key, pendingValue(owner), { nx: true, ex: ttlSeconds });
    if (res !== null) return { claimed: true };
    const state = await this.redis.get<string>(key);
    return { claimed: false, state: state === 'done' ? 'done' : 'pending' };
  }

  /** Lua compare-and-set: only the attempt that still holds the claim may mark it done. */
  public async completeQStashDelivery(messageId: string, ttlSeconds: number, owner: string): Promise<boolean> {
    const key = this.k(`qstash_delivery:${messageId}`);
    const n = await this.redis.eval<[string, string], number>(COMPLETE_IF_OWNER, [key], [pendingValue(owner), String(ttlSeconds)]);
    return Number(n) === 1;
  }

  /** Lua compare-and-delete: a slow attempt can't free a later attempt's claim. */
  public async releaseQStashDelivery(messageId: string, owner: string): Promise<boolean> {
    const key = this.k(`qstash_delivery:${messageId}`);
    const n = await this.redis.eval<[string], number>(RELEASE_IF_OWNER, [key], [pendingValue(owner)]);
    return Number(n) === 1;
  }

  public async recordFileHash(
    guardianId: string,
    hash: string,
    metadata: { filename?: string; sprintId?: string; timestamp: string }
  ): Promise<void> {
    await this.redis.set(this.k(`seen_files:${guardianId}:${hash}`), metadata, { ex: 86400 });
  }

  public async forgetFileHash(guardianId: string, hash: string, recordedNotAfter?: string): Promise<boolean> {
    const key = this.k(`seen_files:${guardianId}:${hash}`);
    if (!recordedNotAfter) return (await this.redis.del(key)) === 1;
    const n = await this.redis.eval<[string], number>(FORGET_IF_RECORDED_NOT_AFTER, [key], [recordedNotAfter]);
    return Number(n) === 1;
  }

  public async getSeenFileMetadata(
    guardianId: string,
    hash: string
  ): Promise<{ filename?: string; sprintId?: string; timestamp: string } | null> {
    return await this.redis.get<{ filename?: string; sprintId?: string; timestamp: string }>(
      this.k(`seen_files:${guardianId}:${hash}`)
    );
  }

  public async addIntakeBatchItem(batchId: string, item: { url: string; fileUniqueId: string; messageId?: number }): Promise<void> {
    await this.redis.rpush(this.k(`intake_batch:${batchId}`), item);
    await this.redis.expire(this.k(`intake_batch:${batchId}`), 3600);
    await this.redis.set(this.k(`intake_last_seen:${batchId}`), Date.now(), { ex: 3600 });
  }

  public async getIntakeLastSeen(batchId: string): Promise<number> {
    const ts = await this.redis.get<number>(this.k(`intake_last_seen:${batchId}`));
    return ts ? Number(ts) : 0;
  }

  public async getIntakeBatchItems(batchId: string): Promise<Array<{ url: string; fileUniqueId: string; messageId?: number }>> {
    const items = await this.redis.lrange<any>(this.k(`intake_batch:${batchId}`), 0, -1);
    return items || [];
  }

  public async clearIntakeBatch(batchId: string): Promise<void> {
    await this.redis.del(this.k(`intake_batch:${batchId}`));
  }

  public async recordChatMessage(
    chatId: string,
    message: { role: 'user' | 'assistant'; text: string; timestamp: string; messageId?: number }
  ): Promise<void> {
    const key = this.k(`chat_history:${chatId}`);
    await this.redis.lpush(key, message);
    await this.redis.ltrim(key, 0, 19);
    await this.redis.expire(key, 86400 * 7);
  }

  public async getRecentChatTurns(
    chatId: string,
    limit: number = 5
  ): Promise<Array<{ role: 'user' | 'assistant'; text: string; timestamp: string; messageId?: number }>> {
    const items = await this.redis.lrange<any>(this.k(`chat_history:${chatId}`), 0, limit - 1);
    return items || [];
  }

  public async trackBotMessage(chatId: string, messageId: number): Promise<void> {
    const key = this.k(`bot_messages:${chatId}`);
    await this.redis.sadd(key, messageId);
    await this.redis.expire(key, 86400 * 7);
  }

  public async getBotMessages(chatId: string): Promise<number[]> {
    const ids = await this.redis.smembers(this.k(`bot_messages:${chatId}`));
    return (ids || []).map(id => Number(id)).filter(id => !isNaN(id));
  }

  public async clearBotMessages(chatId: string): Promise<void> {
    await this.redis.del(this.k(`bot_messages:${chatId}`));
  }

  // Wave 14: Multi-Guardian Family Unit Methods
  public async saveFamilyUnit(family: any): Promise<void> {
    await this.redis.set(this.k(`family:${family.id}`), family);
    for (const g of family.guardians || []) {
      await this.redis.set(this.k(`family_by_chat:${g.chatId}`), family.id);
    }
  }

  public async getFamilyUnit(familyId: string): Promise<any | null> {
    return await this.redis.get<any>(this.k(`family:${familyId}`));
  }

  public async getFamilyByChatId(chatId: string): Promise<any | null> {
    const familyId = await this.redis.get<string>(this.k(`family_by_chat:${chatId}`));
    if (!familyId) return null;
    return this.getFamilyUnit(familyId);
  }
}
