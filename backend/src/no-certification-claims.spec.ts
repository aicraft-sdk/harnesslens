import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const ACCREDITATION_DIR = path.join(ROOT, 'src', 'accreditation');

const FORBIDDEN = /\bcertified\b|\biso[- ]?compliant\b|\bverified\s+(harness|repo(?:sitory)?|secure|compliant)\b/i;

function isExcluded(fullPath: string): boolean {
  return fullPath === ACCREDITATION_DIR || fullPath.startsWith(ACCREDITATION_DIR + path.sep);
}

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (isExcluded(full)) continue;
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) out.push(full);
  }
  return out;
}

describe('no "certified"/"ISO-compliant" language anywhere in backend source', () => {
  it('backend/src source files (excluding backend/src/accreditation/**) are clean', () => {
    for (const file of walkTs(path.join(ROOT, 'src'))) {
      const text = fs.readFileSync(file, 'utf8');
      expect(FORBIDDEN.test(text), `${file} contains forbidden certification language`).toBe(false);
    }
  });

  it('backend/README.md is clean', () => {
    const text = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    expect(FORBIDDEN.test(text), 'backend/README.md contains forbidden certification language').toBe(false);
  });

  it('flags a constructed "Verified Secure" claim', () => {
    expect(FORBIDDEN.test('This tool is Verified Secure by our team.')).toBe(true);
  });

  it('would flag a constructed certification claim if introduced into backend/README.md', () => {
    const text = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    expect(FORBIDDEN.test(`${text}\n\nThis backend is ISO-compliant.`)).toBe(true);
  });

  it('does not flag existing legitimate uses of "verified"', () => {
    expect(FORBIDDEN.test('has not been independently verified')).toBe(false);
    expect(FORBIDDEN.test('cross-verified against 3 sources')).toBe(false);
  });
});
