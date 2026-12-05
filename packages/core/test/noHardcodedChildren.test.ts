import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * Guard for the no-hard-coding rule (ADR-006): child first names, surnames and student-ID literals
 * must not appear in non-test source. Values come from the private registry or settings.
 * Fails with file:line for every hit, so a new literal cannot land silently.
 */
const ROOT = resolve(__dirname, '../../..');
const SCAN_DIRS = ['apps/web/src', 'apps/bot/src', 'packages/core/src', 'packages/adapters/src', 'packages/types/src'];
const NAME_PATTERN = /\b(lara|maya|youssef|omar|nour|malak|sherif|bakri|vakri)\b/i;
/** An opaque ID literal: stu_ plus 12 base32 characters that are not one repeated placeholder character. */
const REAL_ID_PATTERN = /stu_(?!([a-z2-7])\1{11})[a-z2-7]{12}/;

/** Documented placeholders (not child data). Each entry must say why. */
const ALLOWLIST: Array<{ file: string; reason: string }> = [
  { file: 'apps/web/src/ui/tabInfraGate.ts', reason: 'documentation text: "stu_anon_9f8a..." is an example of the anonymised ID shape' },
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'dist' || name === 'test' || name === 'tests') continue;
      walk(full, out);
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
}

describe('no hard-coded child names or student IDs in source', () => {
  it('finds no child name, surname or student-ID literal outside the allowlist', () => {
    const files: string[] = [];
    for (const d of SCAN_DIRS) walk(join(ROOT, d), files);
    const allowed = new Set(ALLOWLIST.map((a) => a.file));
    const hits: string[] = [];
    for (const f of files) {
      const rel = relative(ROOT, f).split(sep).join('/');
      if (allowed.has(rel)) continue;
      readFileSync(f, 'utf-8').split('\n').forEach((line, i) => {
        const code = line.trim();
        if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return; // comments may cite examples
        if (NAME_PATTERN.test(line) || REAL_ID_PATTERN.test(line)) hits.push(`${rel}:${i + 1}: ${code.slice(0, 120)}`);
      });
    }
    expect(hits, hits.join('\n')).toEqual([]);
  });

  it('every allowlist entry still exists (no stale exceptions)', () => {
    for (const a of ALLOWLIST) {
      expect(statSync(join(ROOT, a.file)).isFile(), a.file).toBe(true);
      expect(a.reason.length).toBeGreaterThan(10);
    }
  });
});
