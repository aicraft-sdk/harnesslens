import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScanContext } from '../../scan.js';
import { skillChecks } from './skills.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = path.resolve(__dirname, '../../../test/fixtures');

function checkById(id: string) {
  const check = skillChecks.find((c) => c.id === id);
  if (!check) throw new Error(`fixture assumption broken: check ${id} not found`);
  return check;
}

describe('SKL-01 — plugin-manifest-anchored skills', () => {
  it('passes when the plugin bundle itself is the scan root', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    expect(checkById('SKL-01').run(ctx).passed).toBe(true);
  });

  // plugin-manifest-nested's fixture only ships an agents/ artifact under its anchor (see
  // agents.spec.ts) — the nested scan-root shape is proven end-to-end via AGT-01 instead, since
  // this fixture has no skills/ directory anywhere.
});

describe('SKL-02/SKL-04 — plugin-anchored skill frontmatter', () => {
  it('the fixture skill declares valid, trigger-worthy frontmatter', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    expect(checkById('SKL-02').run(ctx).passed).toBe(true);
    expect(checkById('SKL-04').run(ctx).passed).toBe(true);
  });
});
