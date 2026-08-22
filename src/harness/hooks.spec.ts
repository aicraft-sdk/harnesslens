import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScanContext } from '../scan.js';
import { readNormalizedHooks } from './hooks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = path.resolve(__dirname, '../../test/fixtures');

describe('readNormalizedHooks — claude-code-plugin toolId dispatch', () => {
  it('normalizes a plugin-anchored hooks.json (toolId: claude-code-plugin) instead of returning null', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    const hooks = readNormalizedHooks(ctx);
    expect(hooks).not.toBeNull();
    expect(hooks!.source).toBe('hooks.json');
  });
});
