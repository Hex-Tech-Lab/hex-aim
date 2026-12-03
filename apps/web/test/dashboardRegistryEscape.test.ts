import { describe, it, expect, vi, afterEach } from 'vitest';
import { resetStudentRegistryForTests } from '@hex-aim/core';
import { escapeHtml, escapeJsString, jsonForScript } from '../src/ui/escape.js';
import { applyStudentSlotTokens, resolveSlotTokensRaw } from '../src/studentContext.js';
import { renderDashboardHtml } from '../src/ui/dashboardHtml.js';

const SPECIAL_NAME_1 = `Alpha <img src=x onerror=alert(1)> & "O'Neil"`;
const SPECIAL_NAME_AR_1 = `ألفا </script><script>alert(1)</script>`;
const SPECIAL_NAME_2 = `Beta & "Gamma" 'Delta'`;
const STUB_IDS = ['stu_aaaaaaaaaabb', 'stu_bbbbbbbbbbaa'] as const;

const STUB_REGISTRY_JSON = JSON.stringify([
  {
    id: STUB_IDS[0],
    displayName: SPECIAL_NAME_1,
    displayNameAr: SPECIAL_NAME_AR_1,
    enrolments: [{ schoolId: 'school-stub', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
  {
    id: STUB_IDS[1],
    displayName: SPECIAL_NAME_2,
    displayNameAr: 'بيتا',
    enrolments: [{ schoolId: 'school-stub', yearGroup: 'Y4', from: '2026-09-01', to: null }],
  },
]);

describe('Dashboard registry rendering & XSS escaping (F3)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetStudentRegistryForTests();
  });

  it('escapes HTML, JS strings, and inline script JSON safely', () => {
    expect(escapeHtml(`a<b>&"'`)).toBe('a&lt;b&gt;&amp;&quot;&#39;');
    expect(escapeJsString(`it's "x"</script>`)).not.toMatch(/['"<>]/);
    expect(jsonForScript({ a: '</script>&' })).not.toContain('</script>');
  });

  it('applies context-aware escaping to slot tokens and fails loudly beyond registry size', () => {
    vi.stubEnv('STUDENT_REGISTRY_JSON', STUB_REGISTRY_JSON);
    vi.stubEnv('STUDENT_REGISTRY_PATH', '');
    resetStudentRegistryForTests();

    const src = [
      '<p>__S1_NAME__</p>',
      '<a title="Switch to __S1_NAME__\'s Dossier" href="/x?s=__S1_ID__">x</a>',
      '<button onclick="alert(\'hi __S1_NAME__\')">b</button>',
      '<script>const n = "__S1_NAME__"; const ar = `__S1_NAME_AR__`;</script>',
    ].join('\n');

    const out = applyStudentSlotTokens(src);
    expect(out).not.toMatch(/__S[1-9]_/);
    expect(out).toContain(`<p>${escapeHtml(SPECIAL_NAME_1)}</p>`);
    expect(out).toContain(`title="Switch to ${escapeHtml(SPECIAL_NAME_1)}'s Dossier"`);
    expect(out).not.toContain('<img src=x');
    expect(out).not.toContain('</script><script>');
    expect(resolveSlotTokensRaw('Ask __S2_NAME__')).toBe(`Ask ${SPECIAL_NAME_2}`);
    expect(() => applyStudentSlotTokens('__S3_ID__')).toThrow(/student slot 3/);
  });

  it('renders dashboard using only stubbed registry entries with escaped HTML and JSON script data', () => {
    vi.stubEnv('STUDENT_REGISTRY_JSON', STUB_REGISTRY_JSON);
    vi.stubEnv('STUDENT_REGISTRY_PATH', '');
    resetStudentRegistryForTests();

    const html = renderDashboardHtml();

    // (a) No default fixture names or non-stub student IDs/names appear in rendered output
    for (const fixtureName of ['Student A', 'Student B', 'Student C', 'Student D', 'Student E']) {
      expect(html).not.toMatch(new RegExp(`\\b${fixtureName}\\b`));
    }
    const foundStuIds = new Set(html.match(/\bstu_[a-z2-7]{12}/g) ?? []);
    for (const foundId of foundStuIds) {
      expect(STUB_IDS).toContain(foundId);
    }

    // Only the 2 stubbed students appear (no hard-coded slots 3..5)
    expect(html).toContain('avatar-ring avatar-slot-1');
    expect(html).toContain('avatar-ring avatar-slot-2');
    expect(html).not.toContain('avatar-ring avatar-slot-3');
    expect(html).not.toContain('avatar-stu_');
    expect(html).not.toMatch(/__S[1-9]_/);

    // (b) HTML-special characters in registry names are escaped in HTML text/attributes and serialized in <script>
    expect(html).toContain(escapeHtml(SPECIAL_NAME_1));
    expect(html).toContain(escapeHtml(SPECIAL_NAME_2));
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('</script><script>alert(1)</script>');

    const match = html.match(/const studentsData = (\{.*\});\n/);
    expect(match).not.toBeNull();
    const parsed = JSON.parse(match![1]!);
    expect(Object.keys(parsed)).toEqual([...STUB_IDS]);
    expect(parsed[STUB_IDS[0]].name).toBe(SPECIAL_NAME_1);
    expect(parsed[STUB_IDS[0]].nameAr).toBe(SPECIAL_NAME_AR_1);
  });
});
