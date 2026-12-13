/**
 * Key-stage phase for a year group. Handwriting is stamped with its phase so a sample
 * can be compared with samples from the same stage of schooling.
 * Scope is Years 1 to 6 (Key Stages 1 and 2); anything else returns null.
 */
export const HANDWRITING_PHASES = {
  KS1: 'KS1 (Y1-2)',
  KS2_LOWER: 'KS2 lower (Y3-4)',
  KS2_UPPER: 'KS2 upper (Y5-6)',
} as const;

export function phaseOf(yearGroup: string): string | null {
  const match = /^Y(\d)$/i.exec(yearGroup.trim());
  if (!match) return null;
  const year = Number(match[1]);
  if (year >= 1 && year <= 2) return HANDWRITING_PHASES.KS1;
  if (year >= 3 && year <= 4) return HANDWRITING_PHASES.KS2_LOWER;
  if (year >= 5 && year <= 6) return HANDWRITING_PHASES.KS2_UPPER;
  return null;
}
