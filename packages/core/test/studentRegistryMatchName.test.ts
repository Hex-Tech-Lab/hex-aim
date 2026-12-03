import { describe, it, expect } from 'vitest';
import { StudentRegistry, type StudentRegistryEntry } from '../src/identity/StudentRegistry.js';

const entry = (id: string, displayName: string): StudentRegistryEntry => ({ id, displayName, enrolments: [] });

describe('StudentRegistry.matchName', () => {
  const registry = new StudentRegistry([
    entry('stu_aaaaaaaaaaaa', 'Lara Bakri'),
    entry('stu_bbbbbbbbbbbb', 'Maya Bakri'),
  ]);

  it('matches a full display name exactly, case-insensitively', () => {
    expect(registry.matchName('  lara BAKRI ')).toEqual({ kind: 'match', studentId: 'stu_aaaaaaaaaaaa', match: 'full' });
  });

  it('does not match a different child who shares only the first name', () => {
    expect(registry.matchName('Lara Abdallah')).toEqual({ kind: 'none' });
  });

  it('matches a first name alone when exactly one registered student has it', () => {
    expect(registry.matchName('Maya')).toEqual({ kind: 'match', studentId: 'stu_bbbbbbbbbbbb', match: 'first' });
  });

  it('reports an ambiguous first name instead of choosing one', () => {
    const shared = new StudentRegistry([entry('stu_aaaaaaaaaaaa', 'Lara Bakri'), entry('stu_cccccccccccc', 'Lara Khalil')]);
    expect(shared.matchName('Lara')).toEqual({ kind: 'ambiguous' });
  });

  it('returns none for empty input and matches an opaque id', () => {
    expect(registry.matchName('   ')).toEqual({ kind: 'none' });
    expect(registry.matchName('stu_aaaaaaaaaaaa')).toEqual({ kind: 'match', studentId: 'stu_aaaaaaaaaaaa', match: 'id' });
  });
});

describe('StudentRegistry.guardianChildIds', () => {
  it('lists every child linked to a shared guardian, and none for an unlinked guardian', () => {
    const shared = new StudentRegistry([
      { ...entry('stu_aaaaaaaaaaaa', 'Lara Bakri'), guardianIds: ['guardian_1'] },
      { ...entry('stu_bbbbbbbbbbbb', 'Maya Bakri'), guardianIds: ['guardian_1'] },
      { ...entry('stu_cccccccccccc', 'Other Child'), guardianIds: ['guardian_2'] },
    ]);
    expect(shared.guardianChildIds('guardian_1')).toEqual(['stu_aaaaaaaaaaaa', 'stu_bbbbbbbbbbbb']);
    expect(shared.guardianChildIds('guardian_9')).toEqual([]);
  });
});

