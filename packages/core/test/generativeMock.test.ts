import { describe, it, expect } from 'vitest';
import { GenerativeMockEngine } from '../src/simulation/GenerativeMockEngine.js';
import { ExamSimulationEngine } from '../src/simulation/ExamSimulationEngine.js';

describe('Wave 31: GenerativeMockEngine', () => {
  const engine = GenerativeMockEngine.getInstance();
  const simEngine = ExamSimulationEngine.getInstance();

  it('predicts exam readiness score with cognitive decay and confidence interval', () => {
    const studentAMaths = engine.predictReadiness('stu_aaaaaaaaaaaa', 'maths', 'gl_assessment');
    expect(studentAMaths.studentId).toBe('stu_aaaaaaaaaaaa');
    expect(studentAMaths.predictedExamPercentage).toBeGreaterThanOrEqual(70);
    expect(studentAMaths.predictedExamPercentage).toBeLessThanOrEqual(95);
    expect(studentAMaths.confidenceInterval[0]).toBeLessThan(studentAMaths.predictedExamPercentage);
    expect(studentAMaths.confidenceInterval[1]).toBeGreaterThan(studentAMaths.predictedExamPercentage);
    expect(studentAMaths.anxietyRiskIndex).toBe('moderate_rush_risk');
    expect(studentAMaths.recommendedPacingMins).toBe(18);
    expect(studentAMaths.criticalInterventionConcepts.length).toBeGreaterThan(0);

    const studentBScience = engine.predictReadiness('stu_bbbbbbbbbbbb', 'science', 'cambridge_primary');
    expect(studentBScience.studentId).toBe('stu_bbbbbbbbbbbb');
    expect(studentBScience.predictedExamPercentage).toBeGreaterThanOrEqual(90);
    expect(studentBScience.anxietyRiskIndex).toBe('optimal_flow');
    expect(studentBScience.recommendedPacingMins).toBe(15);
  });

  it('generates an isomorphic mock exam along graduated anxiety curve', () => {
    const mock = engine.generateMockExam({
      studentId: 'stu_aaaaaaaaaaaa',
      subject: 'maths',
      examBoardSpec: 'gl_assessment',
      targetQuestionCount: 4,
    });

    expect(mock.examId).toContain('mock_stu_aaaaaaaaaaaa_maths');
    expect(mock.questions.length).toBe(4);
    expect(mock.difficultyCurve[0]).toBe('warmup_recall');
    expect(mock.difficultyCurve).toContain('targeted_challenge');
    expect(mock.totalPoints).toBe(100);

    for (const q of mock.questions) {
      expect(q.promptText.length).toBeGreaterThan(5);
      expect(q.promptTextAr.length).toBeGreaterThan(5);
      expect(q.options.length).toBe(4);
      expect(['A', 'B', 'C', 'D']).toContain(q.correctAnswer);
      expect(q.explanation.length).toBeGreaterThan(10);
      expect(q.explanationAr.length).toBeGreaterThan(10);
    }
  });

  it('automatically registers the generated mock in ExamSimulationEngine for immediate sitting', () => {
    const mock = engine.generateMockExam({
      studentId: 'stu_bbbbbbbbbbbb',
      subject: 'science',
      examBoardSpec: 'cambridge_primary',
      targetQuestionCount: 3,
    });

    const registered = simEngine.getExam(mock.examId);
    expect(registered).not.toBeNull();
    expect(registered?.examId).toBe(mock.examId);
    expect(registered?.questions.length).toBe(3);

    // End-to-end test: sit and grade the generated exam
    const submission = simEngine.gradeExam(
      mock.examId,
      'stu_bbbbbbbbbbbb',
      {
        [mock.questions[0]!.id]: mock.questions[0]!.correctAnswer,
        [mock.questions[1]!.id]: mock.questions[1]!.correctAnswer,
        [mock.questions[2]!.id]: mock.questions[2]!.correctAnswer,
      },
      320,
      1
    );

    expect(submission.passed).toBe(true);
    expect(submission.percentage).toBe(100);
    expect(submission.adhdPausesTaken).toBe(1);
    expect(submission.feedback.en).toContain('Student B');
  });

  it('allows retrieval and filtering of generated exams by student', () => {
    const studentAExams = engine.listGeneratedExams('stu_aaaaaaaaaaaa');
    expect(studentAExams.length).toBeGreaterThanOrEqual(1);
    expect(studentAExams.every((e) => e.studentId === 'stu_aaaaaaaaaaaa')).toBe(true);

    const first = studentAExams[0]!;
    const fetched = engine.getGeneratedExam(first.examId);
    expect(fetched?.examId).toBe(first.examId);
  });
});
