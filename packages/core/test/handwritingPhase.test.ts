import { describe, expect, it } from 'vitest';
import { HANDWRITING_PHASES, phaseOf } from '../src/handwriting/phase.js';

describe('phaseOf', () => {
  it('maps Years 1 to 6 onto their key-stage phases', () => {
    expect(phaseOf('Y1')).toBe(HANDWRITING_PHASES.KS1);
    expect(phaseOf('Y2')).toBe(HANDWRITING_PHASES.KS1);
    expect(phaseOf('Y3')).toBe(HANDWRITING_PHASES.KS2_LOWER);
    expect(phaseOf('Y4')).toBe(HANDWRITING_PHASES.KS2_LOWER);
    expect(phaseOf('Y5')).toBe(HANDWRITING_PHASES.KS2_UPPER);
    expect(phaseOf('Y6')).toBe(HANDWRITING_PHASES.KS2_UPPER);
  });

  it('returns null outside Years 1 to 6, so no sample gets a guessed phase', () => {
    expect(phaseOf('Reception')).toBeNull();
    expect(phaseOf('Y7')).toBeNull();
    expect(phaseOf('')).toBeNull();
  });

  it('accepts case and surrounding spaces', () => {
    expect(phaseOf(' y4 ')).toBe(HANDWRITING_PHASES.KS2_LOWER);
  });
});
