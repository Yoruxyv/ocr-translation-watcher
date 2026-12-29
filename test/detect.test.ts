import assert from 'node:assert/strict';
import test from 'node:test';
import { parseConfig } from '../src/config.js';
import { addedArticles, detect, includesPath } from '../src/detect.js';
import { countMarkdownWords, readMarkdown } from '../src/markdown.js';
import { ocrSurface, ocrSurfaces } from '../src/ocr.js';
import { parseDictionary } from '../src/parsers.js';
import { baseline, current, currentFiles, configFor, snapshot, sourceJson, targetJson } from './fixtures.js';

const { surfaces } = configFor().locales[0]!;
const findings = (head = current, acknowledgements: string[] = []) =>
  detect(baseline, head, surfaces, [], new Set(acknowledgements));

test('finds new and changed keys, obsolete keys, interpolation mismatches, articles and changed sections', () => {
  const items = findings();
  assert.deepEqual(items.map(item => [item.kind, item.subject, item.certainty]), [
    ['new-document', 'new.md', 'confirmed'],
    ['document-section-changed', 'start.md · Heading: start / install', 'review'],
    ['missing-key', 'added', 'confirmed'],
    ['placeholder-mismatch', 'changed', 'confirmed'],
    ['source-string-changed', 'changed', 'review'],
    ['obsolete-key', 'retired', 'confirmed'],
  ]);
  const changed = items.find(item => item.kind === 'source-string-changed')!;
  assert.equal(changed.before?.value, 'Before {name}');
  assert.equal(changed.after?.value, 'After {name}');
  const section = items.find(item => item.kind === 'document-section-changed')!;
  assert.equal(section.source.line, 3);
  assert.match(section.after!.value, /New instructions/);
  assert.deepEqual(addedArticles(baseline, current, surfaces, []), [{ surface: 'articles', path: 'docs/en/new.md' }]);
});

test('target edits remove mechanical drift but source review requires a scoped acknowledgment', () => {
  const edited = snapshot('3', {
    ...currentFiles,
    [targetJson]: '{"same":"Contoh","changed":"Sesudah {name}","added":"Baru"}',
    'docs/id/new.md': '# Baru\n\nKonten baru.',
    'docs/id/start.md': '# Mulai\n\n## Pasang\n\nCara baru.\n\n## Tetap\n\nTetap.',
  });
  const items = findings(edited);
  assert.deepEqual(items.map(item => item.kind), ['document-section-changed', 'source-string-changed']);
  const accepted = items.map(item => item.fingerprint);
  assert.deepEqual(findings(edited, accepted), []);
  assert.equal(addedArticles(baseline, edited, surfaces, []).length, 1);

  const anotherSourceEdit = snapshot('4', { ...Object.fromEntries(edited.files),
    [sourceJson]: '{"same":"Example","changed":"Updated again {name}","added":"New key"}',
  });
  assert.equal(findings(anotherSourceEdit, accepted)[0]?.kind, 'source-string-changed');
  const confirmed = findings().find(item => item.kind === 'missing-key')!;
  assert.ok(findings(current, [confirmed.fingerprint]).some(item => item.kind === 'missing-key'));
});

test('formatting and target movement preserve review identity, and exclusions match either path', () => {
  const formatted = snapshot('3', { ...currentFiles,
    [sourceJson]: '\n\n' + currentFiles[sourceJson],
    [targetJson]: '\n\n' + currentFiles[targetJson],
  });
  assert.deepEqual(findings().map(item => item.fingerprint), findings(formatted).map(item => item.fingerprint));
  assert.deepEqual(detect(baseline, current, surfaces, ['docs/id/**', 'locale/en.json'], new Set()), []);
});

test('missing keys are detected even when the source literal is intentionally empty', () => {
  const data = snapshot('1', { [sourceJson]: '{"empty":""}', [targetJson]: '{}' });
  const items = detect(data, data, [surfaces[0]!], [], new Set());
  assert.deepEqual(items.map(item => [item.kind, item.subject]), [['missing-key', 'empty']]);
});

test('source word counts skip frontmatter and fenced code', () => {
  const text = [
    '---', '# Metadata comment', 'title: Hidden title', 'tags:', '  - hidden tag', '---',
    '# First heading', '', 'Alpha [visible words](https://example.com/hidden) `ignored inline`.',
    'First line', 'second line.', '',
    '~~~text', 'hidden code goes here', '~~~', '',
    '```sh', 'hidden shell example', '```', '',
    '    hidden indented code', '', 'Closing words.',
  ].join('\n');
  assert.equal(countMarkdownWords(text), 11);
  assert.equal(countMarkdownWords('---\n\nKeep these words.\n\n---\n'), 3);
});

test('Markdown notices structural losses without treating fenced code or translated headings as sections', () => {
  const original = '# Home\n\n## Setup\n\n~~~bash\n# this is a comment\n~~~\n\n| A | B |\n|---|---|\n| X | Y |\n';
  const input = { 'en.md': original, 'id.md': '# Rumah\n\n~~~bash\n# comment still inside code' };
  const data = snapshot('1', input);
  const result = detect(data, data, [{ kind: 'documents', spec: { surface: 'docs', source: 'en.md', target: 'id.md' } }],
    [], new Set());
  assert.deepEqual([...readMarkdown('en.md', original).sections.keys()], ['Heading: home', 'Heading: home / setup']);
  assert.match(result[0]!.detail!, /level 2 heading/);
  assert.match(result[0]!.detail!, /table/);
  assert.match(result[0]!.detail!, /unclosed/);
  assert.equal(result[0]!.certainty, 'review');
});

test('obsolete documents and missing localized documents are confirmed only from complete snapshots', () => {
  const head = snapshot('2', { [sourceJson]: baseline.files.get(sourceJson)!,
    [targetJson]: baseline.files.get(targetJson)!, 'docs/en/start.md': '# Home', 'docs/id/old.md': '# Usang' });
  assert.deepEqual(findings(head).map(item => item.kind), ['obsolete-document', 'missing-document']);
  const invalid = snapshot('3', { [sourceJson]: '{}', [targetJson]: '{}' });
  assert.throws(() => findings(invalid), /No source Markdown files/);
  assert.throws(() => findings(snapshot('3', { ...currentFiles, [targetJson]: '{' })), /Invalid JSON/);
});

test('extracts literal strings in each supported format and rejects ambiguity', () => {
  assert.equal(parseDictionary('ts', 'a.ts', 'const en = { a: "Hello\\nWorld" } as const;', 'en').get('a')?.value,
    'Hello\nWorld');
  assert.equal(parseDictionary('ts', 'a.ts', 'const messages = { en: { "a": "A" } };',
    'messages/en').get('a')?.line, 1);
  assert.equal(parseDictionary('properties', 'x.properties', '# comment\nhello\\ world : Hello\\\n World\\u0021\n')
    .get('hello world')?.value, 'HelloWorld!');
  assert.equal(parseDictionary('kotlin', 'x.kt', 'private val EN: Map<String, String> = mapOf(\n "a" to "A {path}",\n)',
    'EN').get('a')?.line, 2);
  assert.equal(parseDictionary('kotlin', 'x.kt', 'val EN: Map<String, String> = mapOf("a" to "A" + " B")',
    'EN').get('a')?.value, 'A B');
  assert.throws(() => parseDictionary('json', 'a.json', '{"a":"1","a":"2"}'), /Duplicate/);
  assert.throws(() => parseDictionary('ts', 'a.ts', 'const en = { ...common };', 'en'), /Unsupported/);
  assert.throws(() => parseDictionary('ts', 'a.ts', 'const en = { a: dynamic() };', 'en'), /nonliteral/);
  assert.throws(() => parseDictionary('properties', 'a.properties', 'a=\\uxxxx'), /Invalid Unicode/);
  assert.throws(() => parseDictionary('kotlin', 'x.kt', 'val EN: Map<String, String> = mapOf("a" to "$name")', 'EN'),
    /static Kotlin string/);
});

test('placeholder comparison retains occurrence and interpolation type while allowing named reordering', () => {
  const dollar = '$' + '{file}';
  const text = '{name} {{user}} ' + dollar + ' %2$s %1$d {0,number} %% {name}';
  const base = { [sourceJson]: JSON.stringify({ k: text }), [targetJson]: JSON.stringify({
    k: '{name} {0,number} %1$d %2$s ' + dollar + ' {{user}} {name}',
  }) };
  const data = snapshot('1', base);
  assert.deepEqual(detect(data, data, [surfaces[0]!], [], new Set()), []);
  const head = snapshot('2', { ...base, [targetJson]: JSON.stringify({ k: text.replace('{name}', '') }) });
  assert.equal(detect(data, head, [surfaces[0]!], [], new Set())[0]?.kind, 'placeholder-mismatch');
});

test('implicit printf slots preserve argument order and can be made explicit', () => {
  const values = { reordered: '%s %d%%', numbered: '%s %d', name: '%status%' };
  const data = snapshot('1', {
    [sourceJson]: JSON.stringify(values),
    [targetJson]: JSON.stringify({ reordered: '%d%% %s', numbered: '%2$d %1$s', name: '%state%' }),
  });
  const items = detect(data, data, [surfaces[0]!], [], new Set());
  assert.deepEqual(items.map(item => [item.kind, item.subject]), [
    ['placeholder-mismatch', 'name'],
    ['placeholder-mismatch', 'reordered'],
  ]);
  assert.match(items[1]!.detail!, /%2\$d/);
});

test('OCR presets use upstream-specific mappings and Indonesian IDE surfaces stay opt-in', () => {
  assert.equal(ocrSurfaces.length, 12);
  for (const surface of ocrSurfaces) assert.equal(ocrSurface(surface, 'id').spec.surface, surface);
  assert.equal(ocrSurface('readme', 'id').spec.target, 'docs/i18n/README.id-ID.md');
  assert.equal(ocrSurface('vscode-nls', 'ja').spec.target, 'extensions/vscode/package.nls.ja.json');
  assert.equal(ocrSurface('vscode-nls', 'pt').spec.target, 'extensions/vscode/package.nls.pt-br.json');
  const idea = ocrSurface('idea-host', 'zh');
  assert.equal(idea.kind === 'dictionary' && idea.spec.targetSelector, 'ZH_CN');
  assert.match(ocrSurface('idea-bundle', 'zh').spec.target, /OcrBundle_zh_CN.properties$/);
  const config = parseConfig({ version: 1, upstream: configFor().upstream, baseline: baseline.commit,
    locales: [{ id: 'id', surfaces: ['website-ui', 'website-docs'] }] });
  assert.deepEqual(config.locales[0]!.surfaces.map(surface => surface.spec.surface), ['website-ui', 'website-docs']);
  assert.throws(() => parseConfig({ version: 1, upstream: configFor().upstream, baseline: baseline.commit,
    tracker: 'ALIBABA/open-code-review', locales: [] }), /must differ/);
  assert.throws(() => parseConfig({ version: 1, upstream: { repo: 'a/b', branch: '../main' }, baseline: baseline.commit,
    locales: [] }), /branch/);
});

test('website article registrations are checked independently from files', () => {
  const surface = ocrSurface('website-docs', 'id');
  const root = 'pages/src/content/docs/';
  const files = {
    [root + 'en/start.md']: '# Start',
    [root + 'id/start.md']: '# Mulai',
    [root + 'en.ts']: 'import article from "./en/start.md"; const enDocs = { start: article };',
    [root + 'id.ts']: 'import article from "./id/start.md"; const idDocs = { start: article };',
    [root + 'index.ts']: 'const DOC_SLUG_ORDER = ["start"]; const availableTranslations = { en: DOC_SLUG_ORDER, id: [] };'
      + 'const languageLoaders = { en: () => import("./en"), id: () => import("./id") };',
  };
  const data = snapshot('1', files);
  const run = (head = data) => detect(data, head, [surface], [], new Set());
  assert.equal(run()[0]?.kind, 'missing-registration');
  const fixed = snapshot('2', { ...files, [root + 'index.ts']: files[root + 'index.ts']!.replace('id: []', 'id: ["start"]') });
  assert.deepEqual(run(fixed), []);
  const invalid = snapshot('3', { ...files, [root + 'index.ts']: files[root + 'index.ts']!.replace('["start"]', '["other"]') });
  assert.throws(() => run(invalid), /listings disagree/);
});

test('docs use imported navigation with named pages, children and partial locales', () => {
  const surface = ocrSurface('website-docs', 'id');
  const root = 'pages/src/content/docs/';
  const index = 'import { docOrder } from "./navigation"; const availableTranslations = { en: docOrder, id: docOrder };'
    + 'const languageLoaders = { id: () => import("./id") };';
  const navigation = 'const start = { slug: "start" }; export const docGroups = [{ items: [start,'
    + '{ slug: "guide", children: [{ slug: "child" }] }] }];'
    + 'export const docOrder = docGroups.flatMap(pagesIn).map(page => page.slug);';
  const files: Record<string, string> = {};
  for (const lang of ['en', 'id']) {
    const slugs = ['start', 'guide', 'child'];
    for (const slug of slugs) files[root + lang + '/' + slug + '.md'] = '# ' + slug;
    files[root + lang + '.ts'] = slugs.map(slug => 'import ' + slug + ' from "./' + lang + '/' + slug + '.md";').join('')
      + 'const ' + lang + 'Docs = { start, guide, child };';
  }
  function run(nav = navigation, directory = index) {
    const data = snapshot('1', { ...files, [root + 'index.ts']: directory, [root + 'navigation.ts']: nav });
    return detect(data, data, [surface], [], new Set());
  }
  assert.deepEqual(run(), []);
  assert.ok(includesPath([surface], root + 'navigation.ts'));
  const partial = run(navigation, index.replace('id: docOrder', 'id: ["start", "guide"]'));
  assert.deepEqual(partial.map(item => [item.kind, item.subject]), [['missing-registration', 'child']]);
  assert.throws(() => run(navigation.replace('"child"', '"other"')), /listings disagree/);
  assert.throws(() => run(navigation.replace('"child"', 'getSlug()')), /slug/);
  assert.throws(() => run(navigation.replace('"child"', '"guide"')), /duplicate navigation slug/);
  assert.throws(() => run(navigation, index.replace('./navigation', './other')), /documentation order/);
  assert.throws(() => run(''), /navigation/);
});

test('blog activation and standalone Codex guide changes are observable', () => {
  const blog = ocrSurface('website-blog', 'ja');
  const codex = ocrSurface('codex-guide', 'ko');
  const root = 'pages/src/content/blog/';
  const files = {
    [root + 'en/post.md']: '---\ntitle: News\n---\n# Post',
    [root + 'ja/post.md']: '---\ntitle: New\n---\n# Post',
    [root + 'index.ts']: 'import en from "./en/post.md"; import ja from "./ja/post.md";'
      + 'const enPosts = { post: en }; const jaPosts = { post: ja }; const blogMap = { en: enPosts };',
    [codex.spec.source]: '# Integrations\n\n## Codex\n\nBefore.\n\n## Other\n\nBefore.',
    [codex.spec.target]: '# Codex guide',
  };
  const data = snapshot('1', files);
  const head = snapshot('2', { ...files, [codex.spec.source]: files[codex.spec.source]!.replaceAll('Before.', 'After.') });
  const items = detect(data, head, [blog, codex], [], new Set());
  assert.deepEqual(items.map(item => item.kind), ['document-section-changed', 'missing-registration']);
  assert.match(items[0]!.subject, /Heading: integrations \/ codex/);
});
