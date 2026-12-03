import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { compileAllStaticPages, listStaticPages, PUBLIC_BUILD } from '../src/compileStaticPages.js';
import { getStudentRegistry } from '@hex-aim/core';
import { defaultSchoolId, defaultStudentId } from '../src/studentContext.js';

// Every registered display name, Latin and Arabic. The public build must contain none of them.
const reg = getStudentRegistry();
const REGISTERED_NAMES = reg.ids().flatMap((id) => [reg.displayName(id), reg.displayNameAr(id)]);

function walkFiles(root: string, dir: string = root): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(root, full) : [path.relative(root, full)];
  });
}

describe('compileStaticPages publication policy', () => {
  let publicDir: string;

  beforeEach(() => {
    publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-static-'));
  });

  afterEach(() => {
    fs.rmSync(publicDir, { recursive: true, force: true });
  });

  it('public build plans only the neutral root page', () => {
    expect(listStaticPages(PUBLIC_BUILD)).toEqual(['index.html']);
  });

  it('student build plans the dashboard, school, exam and archive pages', () => {
    const planned = listStaticPages({ includeStudentPages: true });
    expect(planned).toContain(`archive/${defaultStudentId()}.html`);
    expect(planned).toContain(`school/${defaultSchoolId()}.html`);
    expect(planned).toContain('exam/exam_y4_sci_term1.html');
    expect(planned).toHaveLength(11);
  });

  it('public build writes only index.html and that page has no child names', () => {
    const written = compileAllStaticPages(publicDir, PUBLIC_BUILD);

    expect(written).toEqual(['index.html']);
    expect(walkFiles(publicDir)).toEqual(['index.html']);
    const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
    expect(html).toContain('AIM');
    for (const name of REGISTERED_NAMES) {
      expect(html).not.toContain(name);
    }
  });

  it('public build removes stale per-student output left by an earlier build', () => {
    for (const dir of ['archive', 'school', 'exam']) {
      fs.mkdirSync(path.join(publicDir, dir), { recursive: true });
      fs.writeFileSync(path.join(publicDir, dir, 'stale.html'), '<p>old</p>');
    }

    compileAllStaticPages(publicDir, PUBLIC_BUILD);

    expect(walkFiles(publicDir)).toEqual(['index.html']);
  });

  it('student build emits exactly the planned pages', () => {
    const options = { includeStudentPages: true };
    const written = compileAllStaticPages(publicDir, options);

    expect(written).toEqual(listStaticPages(options));
    expect(walkFiles(publicDir).sort()).toEqual([...listStaticPages(options)].sort());
  });
});
