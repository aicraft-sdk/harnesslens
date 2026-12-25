import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanCommands, scanPaths } from './instructions.js';
import { contextChecks } from './packs/core/context.js';
import { createScanContext } from './scan.js';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesslens-truth-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function repo(files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return createScanContext(dir);
}

const pkg = (...names: string[]) => JSON.stringify({ scripts: Object.fromEntries(names.map((n) => [n, 'x'])) });
const stale = (scan: { stale: Array<{ reference: string }> }) => scan.stale.map((s) => s.reference);
const run = (id: string, ctx: ReturnType<typeof repo>) => contextChecks.find((c) => c.id === id)!.run(ctx);

describe('scanCommands', () => {
  it('reports a script no package.json has, with its file and line', () => {
    const ctx = repo({ 'package.json': pkg('build'), 'AGENTS.md': '# Guide\n\nRun `npm run build`, then `npm run lint`.\n' });
    expect(scanCommands(ctx)).toEqual({
      checked: 2,
      stale: [{ file: 'AGENTS.md', line: 3, reference: 'npm run lint' }],
    });
  });

  it('reads fenced shell blocks: comments, prompts, env vars, chains and options', () => {
    const block = [
      '```bash',
      'npm ci && npm run gone-a   # comment with npm run ignored',
      '$ CI=1 pnpm --filter web run gone-b',
      'pnpm -w run ok | cat',
      '```',
    ].join('\n');
    expect(stale(scanCommands(repo({ 'package.json': pkg('ok'), 'AGENTS.md': block })))).toEqual([
      'npm run gone-a',
      'pnpm run gone-b',
    ]);
  });

  it('accepts a script that any workspace package has', () => {
    const ctx = repo({ 'package.json': '{}', 'apps/web/package.json': pkg('dev'), 'AGENTS.md': '`npm run dev`' });
    expect(scanCommands(ctx)).toEqual({ checked: 1, stale: [] });
  });

  it('treats `npm test` as the test script', () => {
    expect(stale(scanCommands(repo({ 'package.json': '{}', 'AGENTS.md': '`npm test`' })))).toEqual(['npm test']);
  });

  it('judges shorthand only when the name cannot be a binary', () => {
    const text = '`pnpm tsc`, `yarn eslint .`, `bun run src/a.ts`, `pnpm install`, `bun test`, `pnpm test:e2e`, `yarn run db:up`';
    expect(stale(scanCommands(repo({ 'package.json': pkg('build'), 'AGENTS.md': text })))).toEqual([
      'pnpm test:e2e',
      'yarn run db:up',
    ]);
  });

  it.each([
    ['a negated command', 'Never use `npm run old`.'],
    ['--if-present', '`npm run old --if-present`'],
    ['a placeholder', '`npm run <script>`'],
    ['a non-shell block', '```js\nnpm run old\n```'],
    ['prose', 'then npm run old by hand'],
  ])('stays silent on %s', (_name, text) => {
    expect(scanCommands(repo({ 'package.json': pkg('build'), 'AGENTS.md': text })).stale).toEqual([]);
  });

  it('stays silent when there is nothing to compare with, or it cannot be read', () => {
    expect(scanCommands(repo({ 'AGENTS.md': '`npm run x` and `make y`' }))).toEqual({ checked: 0, stale: [] });
    expect(scanCommands(repo({ 'package.json': '{ broken' }))).toEqual({ checked: 0, stale: [] });
  });

  it('checks make targets, unless includes or pattern rules hide some', () => {
    const makefile = 'VAR := 1\n.PHONY: test\ntest lint: deps\n\techo ok\n';
    const guide = '`make test`, `make lint`, `make gone`\n\n```\nmake sure the tests pass\n```\n';
    expect(stale(scanCommands(repo({ Makefile: makefile, 'AGENTS.md': guide })))).toEqual(['make gone']);
    expect(scanCommands(repo({ Makefile: `include more.mk\n${makefile}` })).checked).toBe(0);
    expect(scanCommands(repo({ Makefile: `%.o: %.c\n\tcc\n${makefile}` })).checked).toBe(0);
  });

  it('reads every root context file and scoped rule, not only the first', () => {
    const ctx = repo({
      'package.json': pkg('build'),
      'AGENTS.md': '`npm run build`',
      'CLAUDE.md': '`npm run a`',
      '.cursor/rules/x.mdc': '`npm run b`',
    });
    expect(scanCommands(ctx).stale.map((s) => s.file)).toEqual(['.cursor/rules/x.mdc', 'CLAUDE.md']);
  });
});

describe('scanPaths', () => {
  it('reports missing paths, links and Claude imports', () => {
    const ctx = repo({
      'src/app.ts': '',
      'docs/a.md': '',
      'CLAUDE.md': '@AGENTS.md\n@docs/a.md\n\nSee `src/app.ts`, `src/gone.ts`, [a](docs/a.md#top) and [b](docs/b.md).\n',
    });
    expect(scanPaths(ctx)).toEqual({
      checked: 5,
      stale: [
        { file: 'CLAUDE.md', line: 1, reference: 'AGENTS.md' },
        { file: 'CLAUDE.md', line: 4, reference: 'docs/b.md' },
        { file: 'CLAUDE.md', line: 4, reference: 'src/gone.ts' },
      ],
    });
  });

  it('accepts folders, other letter case, dropped extensions, monorepo shorthand and paths next to the file', () => {
    const ctx = repo({
      'packages/core/src/util.ts': '',
      'packages/core/AGENTS.md': '`src/util.ts`',
      'src/x.ts': '',
      '.github/pull_request_template.md': '',
      'AGENTS.md': '`packages/core/`, `src/x`, `src/util.ts`, `.github/PULL_REQUEST_TEMPLATE.md`',
    });
    expect(scanPaths(ctx).stale).toEqual([]);
  });

  it.each([
    ['packages and media types', '`@scope/pkg`, `application/json`, `owner/repo`'],
    ['globs and placeholders', '`src/*.ts`, `src/<name>.ts`, `src/your-module.ts`'],
    ['generated and ignored paths', '`src/dist/a.js`, `src/local.json`'],
    ['paths that were removed or are to be made', 'We removed `src/old.ts`. Create `src/new.ts`.'],
    ['web links and anchors', '[a](https://x.dev/a.md) [b](#b) [c](mailto:a@b.c) [d](/abs)'],
    ['paths outside the repo', '`../other/src/a.ts` and [x](../../y.md)'],
    ['code blocks', '```\n`src/gone.ts`\n```'],
  ])('stays silent on %s', (_name, text) => {
    const ctx = repo({ 'src/app.ts': '', '.gitignore': '# local\n/src/local.json\n', 'AGENTS.md': text });
    expect(scanPaths(ctx).stale).toEqual([]);
  });

  it('expands @imports only in CLAUDE.md', () => {
    expect(scanPaths(repo({ 'AGENTS.md': 'ask @team.md' })).checked).toBe(0);
  });
});

describe('CTX-10 and CTX-11', () => {
  it.each(['CTX-10', 'CTX-11'])('%s fails without instructions and passes when nothing can be verified', (id) => {
    expect(run(id, repo({ 'a.js': '' })).passed).toBe(false);
    expect(run(id, repo({ 'AGENTS.md': '# Guide\n' })).passed).toBe(true);
  });

  it('name what is stale and where', () => {
    const ctx = repo({ 'package.json': '{}', 'src/a.ts': '', 'AGENTS.md': '`npm run x`\n`src/b.ts`\n' });
    expect(run('CTX-10', ctx)).toEqual({
      passed: false,
      evidence: "1 of 1 verifiable command(s) don't exist: npm run x (AGENTS.md:1)",
    });
    expect(run('CTX-11', ctx).evidence).toContain('src/b.ts (AGENTS.md:2)');
  });

  it('never call something missing when the scan was cut off', () => {
    const ctx = { ...repo({ 'package.json': '{}', 'AGENTS.md': '`npm run x`' }), truncated: true };
    expect(run('CTX-10', ctx)).toMatchObject({ passed: true, evidence: expect.stringContaining('truncated') });
  });
});
