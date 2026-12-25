/**
 * Tests whether what an agent's instructions name really exists: package
 * scripts, make targets, paths, links and `@` imports. An agent believes what
 * it reads, so one stale line costs it time in every session.
 *
 * A false alarm costs more trust than a missed stale line, so anything that
 * can't be decided from files alone (`pnpm x`, `yarn x` and `bun run x`, which
 * also run binaries, unless the name has a colon, which no binary has; Makefiles with includes or pattern rules; globs, placeholders
 * and generated or ignored paths) is left out rather than guessed.
 *
 * The idea comes from the `instructions` row of OpenFactory
 * (https://github.com/AgentlyLabs/openfactory); this is an independent
 * implementation.
 */

import { posix } from 'node:path';
import { collectRules } from './harness/index.js';
import { CONTEXT_ROOT_FILES } from './harness/registry.js';
import { SKIP_DIRS } from './scan.js';
import type { ScanContext } from './types.js';

export interface StaleReference {
  file: string;
  /** 1-based. */
  line: number;
  /** What the instructions name, e.g. `npm run lint` or `docs/setup.md`. */
  reference: string;
}

export interface ReferenceScan {
  /** How many references could be decided. */
  checked: number;
  stale: StaleReference[];
}

/** Root context files (all of them, not only the first) plus scoped rules. */
export function instructionFiles(ctx: ScanContext): string[] {
  const files = new Set<string>(CONTEXT_ROOT_FILES.filter((f) => ctx.has(f)));
  for (const rule of collectRules(ctx)) files.add(rule.path);
  return [...files].sort();
}

/** The line talks about something that is absent on purpose. */
const NEGATED_RE =
  /\b(?:never|don'?t|do not|does not|doesn'?t|not|no longer|no|without|instead of|avoid|removed|deleted|deprecated|legacy|renamed|moved|used to)\b/i;

/** The line describes something that is yet to exist, or only an example. */
const NOT_YET_RE =
  /\b(?:creat\w*|generat\w*|writ(?:e|es|ten)|outputs?|produc\w*|add(?:s|ed|ing)?|new|e\.g\.?|example|such as|like|if (?:present|it exists|any)|optional\w*|would|ignored|gitignored)\b|\bi\.e\./i;

interface TextLine {
  text: string;
  line: number;
  /** Inside a fenced block: its language, '' when it has none. Undefined outside. */
  fence?: string;
}

function markdownLines(content: string): TextLine[] {
  const out: TextLine[] = [];
  let open: { marker: string; lang: string } | null = null;
  content.split(/\r?\n/).forEach((text, i) => {
    const fence = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(`{3,}|~{3,})\s*([\w+-]*)/.exec(text);
    if (fence) {
      const marker = fence[1]!;
      if (!open) {
        open = { marker, lang: fence[2]!.toLowerCase() };
        return;
      }
      if (marker[0] === open.marker[0] && marker.length >= open.marker.length && !fence[2]) {
        open = null;
        return;
      }
    }
    out.push(open ? { text, line: i + 1, fence: open.lang } : { text, line: i + 1 });
  });
  return out;
}

function codeSpans(text: string): string[] {
  return [...text.matchAll(/(`+)(.+?)\1(?!`)/g)].map((m) => m[2]!.trim());
}

// --- Commands ---------------------------------------------------------------

const SHELL_LANGS = new Set(['', 'sh', 'bash', 'zsh', 'shell', 'console', 'shellsession', 'terminal']);
const NAME_RE = /^[A-Za-z0-9][\w:.\-/]*$/;
/** Options of npm and pnpm that take the next word as their value. */
const VALUE_OPTIONS = new Set(['-F', '--filter', '-C', '--dir', '--prefix', '-w', '--workspace']);

type Command = {
  tool: 'script' | 'make';
  name: string;
  shown: string;
  /** The name may also be a binary or a built-in, so its absence proves nothing. */
  unsure?: boolean;
};

function commandOf(segment: string): Command | null {
  const words = segment
    .trim()
    .replace(/^[$%>]\s+/, '')
    .split(/\s+/);
  while (words[0] && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
  const tool = words.shift();

  if (tool === 'make') {
    // Only the plain form: `make -C dir x` and `make VAR=1 x` are other makefiles or other targets.
    const name = words[0];
    return name && NAME_RE.test(name) ? { tool: 'make', name, shown: `make ${name}` } : null;
  }
  if (tool !== 'npm' && tool !== 'pnpm' && tool !== 'yarn' && tool !== 'bun') return null;
  if (words.includes('--if-present')) return null;

  const rest: string[] = [];
  for (let i = 0; i < words.length && rest.length < 2; i++) {
    const word = words[i]!;
    // pnpm's -w means "the workspace root" and takes no value.
    if (VALUE_OPTIONS.has(word) && !(tool === 'pnpm' && word === '-w')) i++;
    else if (!word.startsWith('-')) rest.push(word);
  }
  const [verb, script] = rest;
  const strict = tool === 'npm' || tool === 'pnpm';
  // `bun test` is bun's own test runner, not a script.
  if (strict && (verb === 'test' || verb === 't')) return { tool: 'script', name: 'test', shown: `${tool} test` };
  if (verb === 'run' || (strict && verb === 'run-script')) {
    if (!script || !NAME_RE.test(script)) return null;
    return { tool: 'script', name: script, shown: `${tool} run ${script}`, unsure: !strict && !script.includes(':') };
  }
  if ((tool === 'pnpm' || tool === 'yarn') && verb && NAME_RE.test(verb)) {
    return { tool: 'script', name: verb, shown: `${tool} ${verb}`, unsure: !verb.includes(':') };
  }
  return null;
}

/** Every script of every package.json, or null when there is none to compare with or one can't be read. */
function packageScripts(ctx: ScanContext): Set<string> | null {
  const manifests = ctx.matching(/(^|\/)package\.json$/);
  if (manifests.length === 0) return null;
  const names = new Set<string>();
  for (const manifest of manifests) {
    try {
      const parsed = JSON.parse(ctx.read(manifest) ?? '') as { scripts?: unknown } | null;
      if (parsed && typeof parsed.scripts === 'object' && parsed.scripts) {
        for (const name of Object.keys(parsed.scripts)) names.add(name);
      }
    } catch {
      return null;
    }
  }
  return names;
}

/** Every target of every makefile, or null when they can't be listed with certainty. */
function makeTargets(ctx: ScanContext): Set<string> | null {
  const makefiles = ctx.matching(/(^|\/)(?:GNUmakefile|[Mm]akefile)$/);
  if (makefiles.length === 0) return null;
  const names = new Set<string>();
  for (const makefile of makefiles) {
    const content = ctx.read(makefile);
    if (content === null) return null;
    for (const line of content.split(/\r?\n/)) {
      if (/^\s*-?s?include\s/.test(line)) return null;
      const rule = /^([^\s#:=][^#:=]*?)\s*::?(?!=)/.exec(line);
      if (!rule) continue;
      if (/[%$]/.test(rule[1]!)) return null;
      for (const name of rule[1]!.split(/\s+/)) names.add(name);
    }
  }
  return names;
}

export function scanCommands(ctx: ScanContext): ReferenceScan {
  const result: ReferenceScan = { checked: 0, stale: [] };
  if (ctx.truncated) return result;
  const known = { script: packageScripts(ctx), make: makeTargets(ctx) };

  for (const file of instructionFiles(ctx)) {
    const seen = new Set<string>();
    for (const { text, line, fence } of markdownLines(ctx.read(file) ?? '')) {
      if (fence !== undefined && !SHELL_LANGS.has(fence)) continue;
      const code = fence === undefined ? codeSpans(text) : [text.replace(/(^|\s)#.*$/, '')];
      if (NEGATED_RE.test(fence === undefined ? text.replace(/`[^`]*`/g, '') : (/#(.*)$/.exec(text)?.[1] ?? ''))) continue;
      for (const segment of code.flatMap((c) => c.split(/&&|\|\||[;|]/))) {
        const command = commandOf(segment);
        if (!command) continue;
        // A block without a language can hold prose: "make sure the tests pass".
        if (command.tool === 'make' && fence === '' && !/^\s*(?:\$\s+)?make\s+\S+\s*$/.test(segment)) continue;
        const names = known[command.tool];
        if (!names || seen.has(command.shown) || (command.unsure && !names.has(command.name))) continue;
        seen.add(command.shown);
        result.checked++;
        if (!names.has(command.name)) result.stale.push({ file, line, reference: command.shown });
      }
    }
  }
  return result;
}

// --- Paths ------------------------------------------------------------------

/** At least one slash and nothing that makes it a glob, a placeholder, a URL or a home path. */
const PATH_RE = /^(?:\.{1,2}\/)*[\w.@-]+(?:\/[\w.@-]+)+\/?$/;
const PLACEHOLDER_RE = /(?:^|[/_.-])(?:foo|bar|baz|xxx+|your|my|example|path)(?:[/_.-]|$)|YYYY|NNN/i;
const IMPORT_RE = /(?:^|\s)@((?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)*\.(?:md|mdc|txt|json|ya?ml|toml))(?=$|[\s,;:)])/g;
const LINK_RE = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*)?\)/g;

/** Literal names and paths from the root .gitignore: what they cover differs between a laptop and CI. */
function ignoredEntries(ctx: ScanContext): string[] {
  return (ctx.read('.gitignore') ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[#!]/.test(l))
    .map((l) => l.replace(/^(?:\*\*\/|\/)/, '').replace(/\/(?:\*{1,2})?$/, ''))
    .filter((l) => l && !/[*?[\]]/.test(l));
}

function isIgnored(path: string, ignored: string[]): boolean {
  return (
    path.split('/').some((segment) => SKIP_DIRS.has(segment)) ||
    ignored.some((entry) => `/${path}/`.includes(`/${entry}/`))
  );
}

export function scanPaths(ctx: ScanContext): ReferenceScan {
  const result: ReferenceScan = { checked: 0, stale: [] };
  if (ctx.truncated) return result;
  const ignored = ignoredEntries(ctx);
  // Every file and every folder above it. Compared without case: a Mac or Windows disk finds
  // `readme.md` as `README.md`, and the same repo must score the same everywhere.
  const files = ctx.files.map((f) => f.toLowerCase());
  const known = new Set<string>();
  for (const file of files) {
    for (let p = file; p !== '.' && !known.has(p); p = posix.dirname(p)) known.add(p);
  }
  const exists = (p: string): boolean => known.has(p.toLowerCase()) || (ctx.exists?.(p) ?? false);

  for (const file of instructionFiles(ctx)) {
    const base = posix.dirname(file);
    const seen = new Set<string>();

    /** Records one path, tried from each folder it may be meant from. Paths outside the repo aren't judged. */
    const judge = (shown: string, line: number, from: string[]): void => {
      const candidates = [...new Set(from.map((dir) => posix.normalize(posix.join(dir, shown)).replace(/\/$/, '')))];
      const inside = candidates.filter((c) => c !== '..' && !c.startsWith('../') && c !== '.');
      if (inside.length < candidates.length || inside.some((c) => isIgnored(c, ignored)) || seen.has(shown)) return;
      seen.add(shown);
      result.checked++;
      if (!inside.some(exists)) result.stale.push({ file, line, reference: shown });
    };

    for (const { text, line, fence } of markdownLines(ctx.read(file) ?? '')) {
      if (fence !== undefined) continue;
      const prose = text.replace(/`[^`]*`/g, '');

      // Only Claude Code expands imports, and only from its own files.
      if (/(^|\/)CLAUDE(?:\.local)?\.md$/.test(file)) {
        for (const m of prose.matchAll(IMPORT_RE)) judge(m[1]!, line, [base]);
      }
      for (const m of prose.matchAll(LINK_RE)) {
        const target = m[1]!.replace(/[#?].*$/, '');
        if (!target || /^(?:[a-z][\w+.-]*:|\/)/i.test(target) || /[<>{}*$%]/.test(target)) continue;
        judge(target, line, [base, '.']);
      }

      if (NEGATED_RE.test(prose) || NOT_YET_RE.test(prose)) continue;
      for (const span of codeSpans(text)) {
        if (!PATH_RE.test(span) || PLACEHOLDER_RE.test(span)) continue;
        const plain = span.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
        // A first folder that isn't here makes it an example, a package or another repo's path.
        const first = plain.split('/')[0]!;
        if (first !== '..' && ![base, '.'].some((dir) => exists(posix.join(dir, first)))) continue;
        // `core/index.ts` for `packages/core/index.ts`, and `src/util` for `src/util.ts`, are fair shorthand.
        const lower = plain.toLowerCase();
        if (files.some((f) => f.endsWith(`/${lower}`) || f.startsWith(`${lower}.`))) continue;
        judge(span, line, [base, '.']);
      }
    }
  }
  return result;
}
