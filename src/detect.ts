import { matchesGlob } from 'node:path';
import { finding, lexical, required } from './model.js';
import type { Dictionary, Documents, Entry, Finding, Snapshot, Surface } from './model.js';
import { parseDictionary } from './parsers.js';
import { readMarkdown } from './markdown.js';
import { readRegistries } from './registry.js';

const location = (path: string) => ({ path, line: 1 });
const isMarkdown = (path: string) => /\.mdx?$/i.test(path);
const markdownIn = (path: string, prefix: string) => path.startsWith(prefix) && isMarkdown(path);

export function includesPath(surfaces: readonly Surface[], path: string): boolean {
  return surfaces.some(surface => {
    const { spec } = surface;
    if (path === spec.source || path === spec.target) return true;
    if (surface.kind === 'dictionary') return false;
    const { registry, tree } = surface.spec;
    return (tree && (markdownIn(path, spec.source) || markdownIn(path, spec.target)))
      || path === registry?.source || path === registry?.target || path === registry?.directory || path === registry?.navigation;
  });
}

function placeholders(value: string): string[] {
  const pattern = /\{\{\s*([\w.-]+)\s*\}\}|\$\{\s*([\w.-]+)\s*\}|\{([\w.-]+)(?:\s*,\s*(number|date|time)[^{}]*)?\}|%(?:%|([1-9]\d*\$)?([sdif])(?=%%|[^\w%]|$)|[A-Za-z_][\w.-]*%)/g;
  let position = 0;
  return [...value.matchAll(pattern)].filter(match => match[0] !== '%%').map(match =>
    match[1] ? '{{' + match[1] + '}}'
      : match[2] ? '${' + match[2] + '}'
      : match[3] ? '{' + match[3] + (match[4] ? ',' + match[4] : '') + '}'
      : match[6] && !match[5] ? '%' + (++position) + '$' + match[6]
      : match[0],
  ).sort(lexical);
}

function dictionary(base: Snapshot, head: Snapshot, spec: Dictionary): Finding[] {
  const old = parseDictionary(spec.format, spec.source, required(base, spec.source), spec.sourceSelector);
  const source = parseDictionary(spec.format, spec.source, required(head, spec.source), spec.sourceSelector);
  const targetText = head.files.get(spec.target);
  const target = targetText === undefined ? new Map<string, Entry>()
    : parseDictionary(spec.format, spec.target, targetText, spec.targetSelector, spec.target === spec.source);

  const result: Finding[] = [];
  for (const [subject, after] of source) {
    const before = old.get(subject);
    const translated = target.get(subject);
    const sites = { surface: spec.surface, subject, source: after, target: translated ?? location(spec.target) };
    if (!translated || (!translated.value.trim() && after.value.trim())) {
      result.push(finding({ ...sites, kind: 'missing-key', certainty: 'confirmed', after,
        detail: before ? 'Existing source key' : 'Source key added since baseline' }));
      continue;
    }

    const expected = placeholders(after.value);
    const actual = placeholders(translated.value);
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      result.push(finding({ ...sites, kind: 'placeholder-mismatch', certainty: 'confirmed', after,
        detail: 'Expected ' + JSON.stringify(expected) + ', found ' + JSON.stringify(actual) }));
    }
    if (before && before.value !== after.value) {
      result.push(finding({ ...sites, kind: 'source-string-changed', certainty: 'review', before, after }));
    }
  }
  for (const [subject, translated] of target) {
    if (!source.has(subject)) {
      const before = old.get(subject);
      result.push(finding({ surface: spec.surface, kind: 'obsolete-key', certainty: 'confirmed',
        subject, source: location(spec.source), target: translated, before }));
    }
  }
  return result;
}

function documentPairs(head: Snapshot, spec: Documents) {
  if (!spec.tree) {
    required(head, spec.source);
    return { pairs: [{ source: spec.source, target: spec.target, subject: spec.source }], registrations: [] as Finding[] };
  }
  const sources = [...head.files.keys()].filter(path => markdownIn(path, spec.source));
  if (!sources.length) throw new Error('No source Markdown files in ' + spec.source);
  const pairs = new Map(sources.map(source => [source, {
    source, target: spec.target + source.slice(spec.source.length), subject: source.slice(spec.source.length),
  }]));
  const registrations: Finding[] = [];
  if (spec.registry) {
    const registry = readRegistries(head, spec);
    for (const [slug, entry] of registry.source) {
      const pair = pairs.get(entry.document);
      if (!pair) throw new Error('English registrations must point to source articles: ' + entry.path + ':' + entry.line);
      const localized = registry.target.get(slug);
      if (localized && markdownIn(localized.document, spec.target)) pair.target = localized.document;
      if (head.files.has(pair.target) && (!localized || localized.document !== pair.target || !registry.available(slug))) {
        registrations.push(finding({
          kind: 'missing-registration', certainty: 'confirmed', surface: spec.surface, subject: slug,
          source: entry, target: localized ?? location(spec.registry.target), sourceDocument: entry.document,
          detail: 'Register ' + pair.target + ' in the target article map and locale directory',
        }));
      }
    }
    for (const [slug, target] of registry.target) {
      if (!registry.source.has(slug)) registrations.push(finding({
        kind: 'obsolete-registration', certainty: 'confirmed', surface: spec.surface,
        subject: slug, source: location(spec.registry.source), target,
      }));
    }
  }
  return { pairs: [...pairs.values()], registrations };
}

function documents(base: Snapshot, head: Snapshot, spec: Documents, input: ReturnType<typeof documentPairs>): Finding[] {
  if (!spec.tree) required(base, spec.source);
  else if (![...base.files.keys()].some(path => markdownIn(path, spec.source))) {
    throw new Error('No baseline Markdown files in ' + spec.source);
  }

  const { pairs, registrations: result } = input;
  const matchedTargets = new Set(pairs.map(pair => pair.target));
  for (const pair of pairs) {
    const { source, target, subject } = pair;
    const common = { surface: spec.surface, source: location(source), target: location(target), sourceDocument: source };
    const previous = base.files.get(source);
    const current = required(head, source);
    const localized = head.files.get(target);
    if (localized === undefined || !localized.trim()) {
      result.push(finding({ ...common, subject, certainty: 'confirmed',
        kind: previous === undefined ? 'new-document' : 'missing-document' }));
      continue;
    }
    const old = previous === undefined ? undefined : readMarkdown(source, previous);
    const now = readMarkdown(source, current);
    const translated = readMarkdown(target, localized);
    if (previous !== undefined) {
      const sectionNames = new Set([...(old?.sections.keys() ?? []), ...now.sections.keys()]);
      for (const section of sectionNames) {
        if (spec.relatedHeading) {
          const trail = section.startsWith('Heading: ') ? section.slice('Heading: '.length).split(' / ') : [];
          if (!trail.includes(spec.relatedHeading.toLowerCase())) continue;
        }
        const before = old?.sections.get(section);
        const after = now.sections.get(section);
        if (before?.value === after?.value) continue;
        result.push(finding({
          ...common, subject: subject + ' · ' + section,
          kind: 'document-section-changed', certainty: 'review', before, after,
          source: after ?? common.source,
          detail: !before ? 'Section added' : !after ? 'Section removed' : 'Section modified',
        }));
      }
    }

    if (spec.relatedHeading) continue;
    const differences: string[] = [];
    for (const [key, count] of now.structure) {
      if (key.startsWith('unclosed ')) continue;
      const actual = translated.structure.get(key) ?? 0;
      if (actual < count) differences.push(key + ': ' + actual + '/' + count);
    }
    const unclosed = translated.structure.get('unclosed fenced code block');
    if (unclosed) differences.push('potentially unclosed code fences: ' + unclosed);
    if (differences.length) {
      result.push(finding({ ...common, subject, kind: 'markdown-structure', certainty: 'review',
        detail: differences.sort(lexical).join('; ') }));
    }
  }
  if (spec.tree) {
    for (const path of head.files.keys()) {
      if (markdownIn(path, spec.target) && !matchedTargets.has(path)) {
        const source = spec.source + path.slice(spec.target.length);
        result.push(finding({ kind: 'obsolete-document', certainty: 'confirmed', surface: spec.surface,
          subject: path.slice(spec.target.length), source: location(source), target: location(path) }));
      }
    }
  }
  return result;
}

export function addedArticles(base: Snapshot, head: Snapshot, surfaces: readonly Surface[], exclusions: readonly string[]) {
  return surfaces.flatMap(surface => {
    if (surface.kind !== 'documents' || !surface.spec.tree) return [];
    return [...head.files.keys()]
      .filter(path => markdownIn(path, surface.spec.source) && !base.files.has(path))
      .filter(path => !exclusions.some(glob => matchesGlob(path, glob)
        || matchesGlob(surface.spec.target + path.slice(surface.spec.source.length), glob)))
      .sort(lexical)
      .map(path => ({ surface: surface.spec.surface, path }));
  });
}

export type Coverage = {
  surface: string;
  kind: 'dictionary' | 'documents' | 'excluded';
  total?: number;
  label?: string;
};

export function inspect(
  base: Snapshot, head: Snapshot, surfaces: readonly Surface[], exclusions: readonly string[],
  acknowledgements: ReadonlySet<string>,
) {
  if (!surfaces.length) throw new Error('Configure at least one surface for each locale');
  const excluded = (source: string, target: string) =>
    exclusions.some(glob => matchesGlob(source, glob) || matchesGlob(target, glob));
  const coverage: Coverage[] = [];
  const findings = surfaces.flatMap(surface => {
    const name = surface.spec.surface;
    if (surface.kind === 'dictionary') {
      const skip = excluded(surface.spec.source, surface.spec.target);
      coverage.push({ surface: name, kind: skip ? 'excluded' : 'dictionary' });
      return dictionary(base, head, surface.spec);
    }
    const input = documentPairs(head, surface.spec);
    const count = input.pairs.filter(pair => !excluded(pair.source, pair.target)).length;
    coverage.push({ surface: name, kind: count ? 'documents' : 'excluded', total: surface.spec.tree ? count : undefined });
    return documents(base, head, surface.spec, input);
  })
    .filter(item => !excluded(item.source.path, item.target.path))
    .filter(item => item.certainty === 'confirmed' || !acknowledgements.has(item.fingerprint))
    .sort((a, b) => lexical(a.surface, b.surface) || lexical(a.source.path, b.source.path)
      || lexical(a.subject, b.subject) || lexical(a.kind, b.kind) || lexical(a.fingerprint, b.fingerprint));
  return { findings, coverage };
}

export function detect(...args: Parameters<typeof inspect>): Finding[] {
  return inspect(...args).findings;
}
