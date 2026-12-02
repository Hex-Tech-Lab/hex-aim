import { getStudentRegistry, StudentRegistryError } from './StudentRegistry.js';

/**
 * Registry lookups by 1-based position (ADR-006).
 * Seeded demo engines key their data by position in the private registry, so no student ID or name
 * is written in code. A lookup beyond the registry size fails loudly.
 */
export function studentIdAt(position: number): string {
  const id = getStudentRegistry().ids()[position - 1];
  if (!id) {
    throw new StudentRegistryError(`Student registry holds fewer than ${position} students`);
  }
  return id;
}

/** Display name for the student at a 1-based registry position. */
export function displayNameAt(position: number): string {
  return getStudentRegistry().displayName(studentIdAt(position));
}

/** Arabic spelling of the name at a 1-based registry position (Arabic copy uses Arabic names). */
export function arabicNameAt(position: number): string {
  return getStudentRegistry().displayNameAr(studentIdAt(position));
}
