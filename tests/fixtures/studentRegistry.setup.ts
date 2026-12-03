/**
 * Shared vitest setup (ADR-006). Every test run uses this generic five-student registry,
 * never a private registry, so no real name, school or clinical detail reaches test output.
 * Slot order matches the dashboard slots: slot 1 is stu_aaaaaaaaaaaa, slot 5 is stu_eeeeeeeeeeee.
 */
const TEST_STUDENT_REGISTRY = [
  {
    id: 'stu_aaaaaaaaaaaa',
    displayName: 'Student A',
    displayNameAr: 'طالب أ',
    parentTitle: 'Parent',
    guardianIds: ['guardian_test_1', 'guardian_987654'], // 987654 = the test parent chat (callbacks use guardian_<chatId>)
    curriculumTrack: 'british',
    neuroProfile: {
      hasAdhdTraits: true,
      hasDyslexiaTraits: true,
      workingMemoryCapacity: 'vulnerable_under_time_pressure',
      optimalSprintDurationMins: 8,
    },
    baselineMastery: { termAverage: 92, subjectMasteries: { science: 94, maths: 82, english: 88 } },
    enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
  {
    id: 'stu_bbbbbbbbbbbb',
    displayName: 'Student B',
    displayNameAr: 'طالب ب',
    parentTitle: 'Parent',
    guardianIds: ['guardian_test_1'],
    curriculumTrack: 'british',
    neuroProfile: {
      hasAdhdTraits: false,
      hasDyslexiaTraits: false,
      workingMemoryCapacity: 'standard',
      optimalSprintDurationMins: 8,
    },
    baselineMastery: { termAverage: 94, subjectMasteries: { science: 96, maths: 86, english: 91 } },
    enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
  {
    id: 'stu_cccccccccccc',
    displayName: 'Student C',
    displayNameAr: 'طالب ج',
    parentTitle: 'Parent',
    guardianIds: ['guardian_test_2'],
    curriculumTrack: 'british',
    enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
  {
    id: 'stu_dddddddddddd',
    displayName: 'Student D',
    displayNameAr: 'طالب د',
    parentTitle: 'Parent',
    guardianIds: ['guardian_test_2'],
    curriculumTrack: 'british',
    enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
  {
    id: 'stu_eeeeeeeeeeee',
    displayName: 'Student E',
    displayNameAr: 'طالب هـ',
    parentTitle: 'Parent',
    guardianIds: ['guardian_test_3'],
    curriculumTrack: 'british',
    enrolments: [{ schoolId: 'school-test-1', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
];

process.env.STUDENT_REGISTRY_JSON = JSON.stringify(TEST_STUDENT_REGISTRY);
process.env.STUDENT_REGISTRY_PATH = '';
