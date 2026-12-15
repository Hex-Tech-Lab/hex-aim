import { dedupeAssessments } from '@hex-aim/core';
import * as fs from 'fs';
import * as path from 'path';
import type {
  IStoragePort,
  QStashDeliveryClaim,
  Student,
  Guardian,
  AssessmentSubmission,
  CognitiveGap,
  RemediationSprint,
  CoachingGuide,
  TrendDataPoint,
  GuardianStrikeRecord
} from '@hex-aim/types';

export class GitStateStorageAdapter implements IStoragePort {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || path.resolve(process.cwd(), 'manifest/state');
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  private filePath(category: string, id: string): string {
    const dir = path.join(this.baseDir, category);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, `${id}.json`);
  }

  private readJson<T>(category: string, id: string): T | null {
    const p = this.filePath(category, id);
    if (!fs.existsSync(p)) return null;
    try {
      const data = fs.readFileSync(p, 'utf-8');
      return JSON.parse(data) as T;
    } catch {
      return null;
    }
  }

  private writeJson<T>(category: string, id: string, data: T): void {
    const p = this.filePath(category, id);
    fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf-8');
  }

  public async getStudent(id: string): Promise<Student | null> {
    return this.readJson<Student>('students', id);
  }

  public async saveStudent(student: Student): Promise<void> {
    this.writeJson('students', student.id, student);
  }

  public async listStudents(schoolId?: string, yearGroup?: string): Promise<Student[]> {
    const dir = path.join(this.baseDir, 'students');
    if (!fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    const list: Student[] = [];
    for (const f of files) {
      const id = f.replace('.json', '');
      const s = await this.getStudent(id);
      if (s) {
        if (schoolId && s.schoolId !== schoolId) continue;
        if (yearGroup && s.yearGroup !== yearGroup) continue;
        list.push(s);
      }
    }
    return list;
  }

  public async getGuardian(id: string): Promise<Guardian | null> {
    return this.readJson<Guardian>('guardians', id);
  }

  public async getGuardianByChatId(chatId: string): Promise<Guardian | null> {
    const dir = path.join(this.baseDir, 'guardians');
    if (!fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    for (const f of files) {
      const id = f.replace('.json', '');
      const g = await this.getGuardian(id);
      if (g && g.chatId === chatId) return g;
    }
    return null;
  }

  public async saveGuardian(guardian: Guardian): Promise<void> {
    this.writeJson('guardians', guardian.id, guardian);
  }

  public async saveAssessment(submission: AssessmentSubmission): Promise<void> {
    const existing = (await this.getStudentAssessments(submission.studentId)) || [];
    // Same merge as the Redis adapter, so a retried job can't store the same test twice.
    this.writeJson('assessments', submission.studentId, dedupeAssessments([...existing, submission]));
  }

  public async getStudentAssessments(studentId: string, subjectId?: string): Promise<AssessmentSubmission[]> {
    const list = this.readJson<AssessmentSubmission[]>('assessments', studentId) || [];
    if (subjectId) {
      return list.filter(a => a.subjectId === subjectId);
    }
    return list;
  }

  public async getStudentGaps(studentId: string): Promise<CognitiveGap[]> {
    return this.readJson<CognitiveGap[]>('gaps', studentId) || [];
  }

  public async saveStudentGaps(studentId: string, gaps: CognitiveGap[]): Promise<void> {
    this.writeJson('gaps', studentId, gaps);
  }

  public async saveRemediationSprint(sprint: RemediationSprint): Promise<void> {
    this.writeJson('sprints', sprint.id, sprint);
  }

  public async getRemediationSprint(id: string): Promise<RemediationSprint | null> {
    return this.readJson<RemediationSprint>('sprints', id);
  }

  public async saveCoachingGuide(guide: CoachingGuide): Promise<void> {
    this.writeJson('guides', guide.id, guide);
  }

  public async getCoachingGuide(id: string): Promise<CoachingGuide | null> {
    return this.readJson<CoachingGuide>('guides', id);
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
    return this.readJson<GuardianStrikeRecord>('strikes', guardianId);
  }

  public async saveGuardianStrikes(record: GuardianStrikeRecord): Promise<void> {
    this.writeJson('strikes', record.guardianId, record);
  }

  public async hasSeenFileHash(guardianId: string, hash: string): Promise<boolean> {
    const meta = this.readJson<{ filename?: string; sprintId?: string; timestamp: string }>('seen_files', `${guardianId}_${hash}`);
    return meta !== null;
  }

  public async recordFileHash(
    guardianId: string,
    hash: string,
    metadata: { filename?: string; sprintId?: string; timestamp: string },
    _ttlSeconds?: number
  ): Promise<void> {
    this.writeJson('seen_files', `${guardianId}_${hash}`, metadata);
  }

  public async getSeenFileMetadata(
    guardianId: string,
    hash: string
  ): Promise<{ filename?: string; sprintId?: string; timestamp: string } | null> {
    return this.readJson<{ filename?: string; sprintId?: string; timestamp: string }>('seen_files', `${guardianId}_${hash}`);
  }

  /** Same contract as the Redis adapter. Not atomic across instances, like the rest of the git-state fallback. */
  public async forgetFileHash(guardianId: string, hash: string, recordedNotAfter?: string): Promise<boolean> {
    const id = `${guardianId}_${hash}`;
    const meta = this.readJson<{ timestamp: string }>('seen_files', id);
    if (!meta) return false;
    if (recordedNotAfter && !(meta.timestamp <= recordedNotAfter)) return false;
    try {
      fs.unlinkSync(this.filePath('seen_files', id));
      return true;
    } catch {
      return false;
    }
  }

  // QStash replay guard. The git-state fallback has no atomic set-if-not-exists, so the claim is
  // process-local (same instance only). Expiry follows the TTL passed in, as in the Redis adapter.
  /** Not atomic across instances. The job route returns 503 Service Unavailable instead of processing. */
  public readonly atomicClaims = false;
  private qstashDeliveries = new Map<string, { state: 'pending' | 'done'; expiresAt: number; owner?: string }>();

  public async claimQStashDelivery(messageId: string, ttlSeconds: number, owner: string): Promise<QStashDeliveryClaim> {
    const existing = this.qstashDeliveries.get(messageId);
    if (existing && existing.expiresAt > Date.now()) return { claimed: false, state: existing.state };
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

  // Wave 14: Multi-Guardian Family Unit Methods
  public async saveFamilyUnit(family: any): Promise<void> {
    this.writeJson('families', family.id, family);
    for (const g of family.guardians || []) {
      this.writeJson('family_by_chat', g.chatId, { familyId: family.id });
    }
  }

  public async getFamilyUnit(familyId: string): Promise<any | null> {
    return this.readJson<any>('families', familyId);
  }

  public async getFamilyByChatId(chatId: string): Promise<any | null> {
    const meta = this.readJson<{ familyId: string }>('family_by_chat', chatId);
    if (!meta?.familyId) return null;
    return this.getFamilyUnit(meta.familyId);
  }
}
