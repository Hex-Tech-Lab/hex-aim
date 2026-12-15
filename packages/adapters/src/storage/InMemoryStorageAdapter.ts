import { dedupeAssessments } from '@hex-aim/core';
import type {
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

export class InMemoryStorageAdapter implements IStoragePort {
  private students = new Map<string, Student>();
  private guardians = new Map<string, Guardian>();
  private assessments = new Map<string, AssessmentSubmission[]>();
  private gaps = new Map<string, CognitiveGap[]>();
  private sprints = new Map<string, RemediationSprint>();
  private guides = new Map<string, CoachingGuide>();
  private strikes = new Map<string, GuardianStrikeRecord>();
  private seenFiles = new Map<string, { filename?: string; sprintId?: string; timestamp: string }>();
  private canonicalMasters = new Map<string, CanonicalAssessmentMaster>();

  public async getStudent(id: string): Promise<Student | null> {
    return this.students.get(id) || null;
  }

  public async saveStudent(student: Student): Promise<void> {
    this.students.set(student.id, { ...student });
  }

  public async listStudents(schoolId?: string, yearGroup?: string): Promise<Student[]> {
    let list = Array.from(this.students.values());
    if (schoolId) {
      list = list.filter(s => s.schoolId === schoolId);
    }
    if (yearGroup) {
      list = list.filter(s => s.yearGroup === yearGroup);
    }
    return list;
  }

  public async getGuardian(id: string): Promise<Guardian | null> {
    return this.guardians.get(id) || null;
  }

  public async getGuardianByChatId(chatId: string): Promise<Guardian | null> {
    for (const g of this.guardians.values()) {
      if (g.chatId === chatId) return g;
    }
    return null;
  }

  public async saveGuardian(guardian: Guardian): Promise<void> {
    this.guardians.set(guardian.id, { ...guardian });
  }

  public async saveAssessment(submission: AssessmentSubmission): Promise<void> {
    const list = this.assessments.get(submission.studentId) || [];
    // Same merge as the Redis adapter, so a retried job can't store the same test twice.
    this.assessments.set(submission.studentId, dedupeAssessments([...list, { ...submission }]));
  }

  public async getStudentAssessments(studentId: string, subjectId?: string): Promise<AssessmentSubmission[]> {
    const list = this.assessments.get(studentId) || [];
    if (subjectId) {
      return list.filter(a => a.subjectId === subjectId);
    }
    return list;
  }

  public async saveCanonicalMaster(master: CanonicalAssessmentMaster): Promise<void> {
    this.canonicalMasters.set(master.id, { ...master });
  }

  public async getCanonicalMaster(id: string): Promise<CanonicalAssessmentMaster | null> {
    return this.canonicalMasters.get(id) || null;
  }

  public async findCanonicalMaster(
    schoolId: string,
    yearGroup: string,
    subjectId: string,
    termWeek: number
  ): Promise<CanonicalAssessmentMaster | null> {
    const targetSchool = schoolId.toLowerCase().trim();
    const targetYear = yearGroup.toUpperCase().trim();
    const targetSubject = subjectId.toLowerCase().trim();

    for (const master of this.canonicalMasters.values()) {
      if (
        master.schoolId.toLowerCase().trim() === targetSchool &&
        master.yearGroup.toUpperCase().trim() === targetYear &&
        master.subjectId.toLowerCase().trim() === targetSubject &&
        master.termWeek === termWeek
      ) {
        return { ...master };
      }
    }
    return null;
  }

  public async getStudentGaps(studentId: string): Promise<CognitiveGap[]> {
    return this.gaps.get(studentId) || [];
  }

  public async saveStudentGaps(studentId: string, gaps: CognitiveGap[]): Promise<void> {
    this.gaps.set(studentId, [...gaps]);
  }

  public async saveRemediationSprint(sprint: RemediationSprint): Promise<void> {
    this.sprints.set(sprint.id, { ...sprint });
  }

  public async getRemediationSprint(id: string): Promise<RemediationSprint | null> {
    return this.sprints.get(id) || null;
  }

  public async saveCoachingGuide(guide: CoachingGuide): Promise<void> {
    this.guides.set(guide.id, { ...guide });
  }

  public async getCoachingGuide(id: string): Promise<CoachingGuide | null> {
    return this.guides.get(id) || null;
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
    return this.strikes.get(guardianId) || null;
  }

  public async saveGuardianStrikes(record: GuardianStrikeRecord): Promise<void> {
    this.strikes.set(record.guardianId, { ...record });
  }

  public async hasSeenFileHash(guardianId: string, hash: string): Promise<boolean> {
    return this.seenFiles.has(`${guardianId}:${hash}`);
  }

  public async recordFileHash(
    guardianId: string,
    hash: string,
    metadata: { filename?: string; sprintId?: string; timestamp: string },
    _ttlSeconds?: number
  ): Promise<void> {
    this.seenFiles.set(`${guardianId}:${hash}`, { ...metadata });
  }

  public async forgetFileHash(guardianId: string, hash: string, recordedNotAfter?: string): Promise<boolean> {
    const key = `${guardianId}:${hash}`;
    const meta = this.seenFiles.get(key);
    if (!meta) return false;
    if (recordedNotAfter && !(meta.timestamp <= recordedNotAfter)) return false;
    return this.seenFiles.delete(key);
  }

  public async getSeenFileMetadata(
    guardianId: string,
    hash: string
  ): Promise<{ filename?: string; sprintId?: string; timestamp: string } | null> {
    return this.seenFiles.get(`${guardianId}:${hash}`) || null;
  }

  // QStash replay guard (process-local; mirrors the Redis NX + EX semantics, including expiry).
  // Atomic within one process only: a Worker runs many isolates, so these claims are not shared.
  // atomicClaims is therefore false unless the caller opts in (StorageFactory does so only when the
  // in-memory store was asked for by name, as tests and local dev do). The silent fallback used when
  // Redis is not configured stays false, so the job route answers 503 instead of trusting local claims.
  public readonly atomicClaims: boolean;
  private qstashDeliveries = new Map<string, { state: 'pending' | 'done'; expiresAt: number; owner?: string }>();

  constructor(options: { atomicClaims?: boolean } = {}) {
    this.atomicClaims = options.atomicClaims === true;
  }

  /** Drops every expired delivery claim, so finished message ids do not accumulate for the life of the process. */
  private sweepExpiredDeliveries(now: number): void {
    for (const [id, entry] of this.qstashDeliveries) {
      if (entry.expiresAt <= now) this.qstashDeliveries.delete(id);
    }
  }

  private liveDelivery(messageId: string): { state: 'pending' | 'done'; expiresAt: number; owner?: string } | undefined {
    const entry = this.qstashDeliveries.get(messageId);
    if (entry && entry.expiresAt <= Date.now()) {
      this.qstashDeliveries.delete(messageId);
      return undefined;
    }
    return entry;
  }

  public async claimQStashDelivery(messageId: string, ttlSeconds: number, owner: string): Promise<QStashDeliveryClaim> {
    this.sweepExpiredDeliveries(Date.now());
    const existing = this.liveDelivery(messageId);
    if (existing) return { claimed: false, state: existing.state };
    this.qstashDeliveries.set(messageId, { state: 'pending', expiresAt: Date.now() + ttlSeconds * 1000, owner });
    return { claimed: true };
  }

  /** True only while that attempt still holds a live pending claim. */
  private holdsDelivery(messageId: string, owner: string): boolean {
    const entry = this.qstashDeliveries.get(messageId);
    return !!entry && entry.expiresAt > Date.now() && entry.state === 'pending' && entry.owner === owner;
  }

  public async completeQStashDelivery(messageId: string, ttlSeconds: number, owner: string): Promise<boolean> {
    if (!this.holdsDelivery(messageId, owner)) return false;
    this.qstashDeliveries.set(messageId, { state: 'done', expiresAt: Date.now() + ttlSeconds * 1000 });
    return true;
  }

  public async releaseQStashDelivery(messageId: string, owner: string): Promise<boolean> {
    if (!this.holdsDelivery(messageId, owner)) return false;
    this.qstashDeliveries.delete(messageId);
    return true;
  }

  private intakeBatches = new Map<string, Array<{ url: string; fileUniqueId: string; messageId?: number }>>();

  public async addIntakeBatchItem(batchId: string, item: { url: string; fileUniqueId: string; messageId?: number }): Promise<void> {
    const list = this.intakeBatches.get(batchId) || [];
    list.push(item);
    this.intakeBatches.set(batchId, list);
  }

  public async getIntakeBatchItems(batchId: string): Promise<Array<{ url: string; fileUniqueId: string; messageId?: number }>> {
    return this.intakeBatches.get(batchId) || [];
  }

  public async clearIntakeBatch(batchId: string): Promise<void> {
    this.intakeBatches.delete(batchId);
  }

  // Wave 14: Multi-Guardian Family Unit Methods
  private families = new Map<string, any>();

  public async saveFamilyUnit(family: any): Promise<void> {
    this.families.set(family.id, { ...family });
    for (const g of family.guardians || []) {
      this.families.set(`chat_${g.chatId}`, family.id);
    }
  }

  public async getFamilyUnit(familyId: string): Promise<any | null> {
    return this.families.get(familyId) || null;
  }

  public async getFamilyByChatId(chatId: string): Promise<any | null> {
    const familyId = this.families.get(`chat_${chatId}`);
    if (!familyId) return null;
    return this.getFamilyUnit(familyId);
  }
}
