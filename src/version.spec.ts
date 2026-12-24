import * as fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOOL_VERSION } from './score.js';

describe('TOOL_VERSION', () => {
  it('matches the version in package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(TOOL_VERSION).toBe(pkg.version);
  });
});
