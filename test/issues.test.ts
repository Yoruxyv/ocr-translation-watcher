import assert from 'node:assert/strict';
import test from 'node:test';
import { readConfig } from '../src/config.js';
import { GitHubTracker, reconcile, renderIssue } from '../src/issues.js';
import type { Issue, Report, Tracker } from '../src/issues.js';
import { finding } from '../src/model.js';
import { scan } from '../src/scan.js';
import { baseline, current, currentFiles, configFor, sha, snapshot, sourceJson, targetJson } from './fixtures.js';

class MemoryTracker implements Tracker {
  issue?: Issue;
  reserved = new Set<string>();
  events: string[] = [];
  loseCreateResponse = false;
  rejectBeforeCreate = false;

  async list(): Promise<Issue[]> { return this.issue ? [structuredClone(this.issue)] : []; }
  async reserve(label: string): Promise<boolean> {
    if (this.reserved.has(label)) return false;
    this.reserved.add(label);
    this.events.push('reserve');
    return true;
  }
  async create(data: { title: string; body: string; labels: string[] }): Promise<void> {
    if (this.rejectBeforeCreate) throw new Error('Create failed');
    assert.equal(this.issue, undefined);
    this.issue = { number: 17, body: data.body, labels: data.labels, state: 'open', pullRequest: false };
    this.events.push('create');
    if (this.loseCreateResponse) throw new Error('Response lost');
  }
  async update(number: number, data: { body?: string; state?: 'open' | 'closed' }): Promise<void> {
    assert.equal(number, 17);
    assert.equal(this.issue?.number, number);
    Object.assign(this.issue!, data);
    this.events.push(data.state ?? 'edit');
  }
}

async function report(): Promise<Report> {
  return (await scan(configFor(), undefined, async () => ({ base: baseline, head: current })))[0]!;
}

test('one persistent issue is created, updated, trimmed, closed and reopened without comments', async () => {
  const tracker = new MemoryTracker();
  const initial = await report();
  const clean = { ...initial, findings: [] };
  assert.equal(await reconcile(tracker, clean), 'unchanged');
  assert.deepEqual(tracker.events, []);
  const first = { ...initial, findings: [initial.findings[0]!] };
  assert.equal(await reconcile(tracker, first), 'created');
  const original = tracker.issue!.body;
  assert.match(original!, /new\.md/);

  const moved = { ...first, head: sha('3'), findings: [{ ...first.findings[0]!, source: { path: 'docs/en/new.md', line: 18 } }] };
  assert.equal(await reconcile(tracker, moved), 'unchanged');
  assert.equal(tracker.issue!.body, original);
  assert.equal(await reconcile(tracker, initial), 'updated');
  assert.equal(await reconcile(tracker, { ...initial, findings: [...initial.findings].reverse() }), 'unchanged');

  const remaining = { ...initial, findings: initial.findings.filter(item => item.kind === 'missing-key') };
  assert.equal(await reconcile(tracker, remaining), 'updated');
  assert.doesNotMatch(tracker.issue!.body!, /new\.md|Retired|placeholder/);
  assert.equal(await reconcile(tracker, clean), 'closed');
  assert.match(tracker.issue!.body!, /All tracked findings are resolved/);
  assert.equal(await reconcile(tracker, clean), 'unchanged');
  assert.equal(await reconcile(tracker, remaining), 'reopened');
  assert.equal(tracker.issue!.number, 17);
  assert.deepEqual(tracker.events, ['reserve', 'create', 'edit', 'edit', 'closed', 'open']);
});

test('overview counts only missing translations and retains the detailed checks', async () => {
  const head = snapshot('3', { ...currentFiles, 'docs/id/start.md': '# Mulai' });
  const config = configFor();
  const [data] = await scan(config, undefined, async () => ({ base: baseline, head }));
  const rendered = renderIssue(data!);
  assert.ok(rendered.body.includes('Translate 1 key and 1 document.** 6 source words in missing translations.'));
  assert.ok(rendered.body.includes('| <code>articles</code> | ⚠️ 1/2 articles present | 2 |'));
  assert.ok(rendered.body.includes('| <code>strings</code> | ⚠️ 1 missing key · 2 fixes required | 1 |'));
  assert.ok(rendered.body.includes('Updates requiring review (3)'));
  assert.ok(rendered.body.includes('<details>\n<summary>View affected items and suggested actions (7)</summary>'));
  assert.ok(rendered.body.endsWith('</details>\n'));
  assert.doesNotMatch(rendered.body.split('<details>')[0]!, /Fingerprint|Source words|new\.md/);
  assert.match(rendered.body, /### articles\n\n\| Status \| Finding \| Source \| Target \|/);
  assert.match(rendered.body, /\| Confirmed \| Translate the new article <code>new\.md<\/code>/);
  assert.match(rendered.body, /docs\/en\/new\.md\?plain=1#L1/);
  assert.match(rendered.body, /\| <code>docs\/id\/new\.md<\/code> \|/);
  assert.match(rendered.body, /\[Previous\]\(https:\/\/github\.com\/alibaba\/open-code-review\/blob\//);
  const review = data!.findings.find(item => item.kind === 'source-string-changed')!;
  assert.ok(rendered.body.includes('Fingerprint <code>' + review.fingerprint + '</code>'));
  assert.ok(rendered.body.includes('After {name}'));

  config.locales[0]!.acknowledged.add(review.fingerprint);
  const [acknowledged] = await scan(config, undefined, async () => ({ base: baseline, head }));
  const acknowledgedBody = renderIssue(acknowledged!).body;
  assert.ok(!acknowledgedBody.includes(review.fingerprint));
  assert.ok(acknowledgedBody.includes('| <code>strings</code> | ⚠️ 1 missing key · 2 fixes required | 0 |'));
});

test('coverage reflects matched files and exclusions while reviews carry no word estimate', async () => {
  const config = configFor();
  const head = snapshot('3', {
    ...currentFiles, [sourceJson]: baseline.files.get(sourceJson)!, [targetJson]: baseline.files.get(targetJson)!,
    'docs/id/new.md': '# Baru',
  });
  const run = async () => (await scan(config, undefined, async () => ({ base: baseline, head })))[0]!;
  const data = await run();
  const { body } = renderIssue(data);
  assert.ok(body.includes('No new keys or documents to translate.'));
  assert.ok(body.includes('✅ 2/2 articles present | 1 |'));
  assert.ok(body.includes('✅ No missing keys | 0 |'));
  assert.doesNotMatch(body, /source words|All tracked translation checks passed/i);
  const tracker = new MemoryTracker();
  assert.equal(await reconcile(tracker, data), 'created');
  assert.equal(await reconcile(tracker, { ...data, findings: data.findings.map(f => ({ ...f, sourceWords: 9999 })) }), 'unchanged');
  config.locales[0]!.exclude.push('docs/id/new.md');
  const reduced = await run();
  assert.equal(await reconcile(tracker, reduced), 'updated');
  assert.ok(tracker.issue!.body!.includes('1/1 article present'));
  assert.equal(await reconcile(tracker, reduced), 'unchanged');
  config.locales[0]!.acknowledged.add(data.findings[0]!.fingerprint);
  assert.equal(await reconcile(tracker, await run()), 'closed');
  assert.ok(tracker.issue!.body!.includes('All tracked translation checks passed'));
  assert.doesNotMatch(tracker.issue!.body!, /<details>|Updates requiring review/);
});

test('Indonesian skips the blog without changing the other blog presets', async () => {
  for (const path of ['watcher.config.json', 'examples/coverage.config.json']) {
    const config = await readConfig(path);
    const id = config.locales.find(locale => locale.id === 'id')!;
    assert.deepEqual(id.surfaces.map(s => s.spec.surface), ['website-ui', 'website-docs', 'readme', 'contributing']);
    if (path.startsWith('examples/')) {
      assert.deepEqual(config.locales.filter(locale => locale.surfaces.some(s => s.spec.surface === 'website-blog'))
        .map(locale => locale.id), ['zh', 'ja']);
    }
  }
});

test('legacy issues migrate once without changing their identity or state', async () => {
  const data = await report();
  const rendered = renderIssue(data);
  for (const state of ['open', 'closed'] as const) {
    const tracker = new MemoryTracker();
    tracker.issue = {
      number: 17, state, pullRequest: false, labels: ['ocr-translation-watcher:id'],
      body: '<!-- ocr-translation-watcher:v1:id -->\r\n<!-- findings:' + rendered.digest + ' -->\r\n'
        + (state === 'open' ? '<!-- layout:v2:' + '1'.repeat(64) + ' -->' : '') + '\r\nOld checklist',
    };
    assert.equal(await reconcile(tracker, data), 'updated');
    assert.equal(tracker.issue.number, 17);
    assert.equal(tracker.issue.state, state);
    assert.match(tracker.issue.body!, /<!-- layout:v3:[a-f0-9]{64} -->/);
    assert.equal(await reconcile(tracker, data), 'unchanged');
    assert.deepEqual(tracker.events, ['edit']);
  }
});

test('source word changes refresh the table without changing the finding set or issue state', async () => {
  const tracker = new MemoryTracker();
  const first = await report();
  assert.equal(await reconcile(tracker, first), 'created');
  tracker.issue!.state = 'closed';
  const head = snapshot('3', { ...currentFiles, 'docs/en/new.md': '# New page\n\nMore English words here.' });
  const [second] = await scan(configFor(), undefined, async () => ({ base: baseline, head }));
  assert.equal(renderIssue(first).digest, renderIssue(second!).digest);
  assert.equal(await reconcile(tracker, second!), 'updated');
  assert.equal(tracker.issue!.state, 'closed');
  assert.ok(tracker.issue!.body!.includes('8 source words in missing translations.'));
  assert.equal(await reconcile(tracker, second!), 'unchanged');
  assert.deepEqual(tracker.events, ['reserve', 'create', 'edit']);
});

test('manual closure is respected until the findings materially change', async () => {
  const tracker = new MemoryTracker();
  const data = await report();
  const first = { ...data, findings: [data.findings[0]!] };
  assert.equal(await reconcile(tracker, first), 'created');
  tracker.issue!.state = 'closed';
  assert.equal(await reconcile(tracker, first), 'unchanged');
  assert.deepEqual(tracker.events, ['reserve', 'create']);
  assert.equal(await reconcile(tracker, data), 'reopened');
});

test('simultaneous first scans compete for one permanent reservation', async () => {
  const tracker = new MemoryTracker();
  const data = await report();
  const attempts = await Promise.allSettled(
    Array.from({ length: 12 }, () => reconcile(tracker, data)),
  );
  assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled' && attempt.value === 'created').length, 1);
  for (const attempt of attempts) {
    if (attempt.status === 'rejected') assert.match(String(attempt.reason), /already reserved/);
  }
  assert.deepEqual(tracker.events, ['reserve', 'create']);
  assert.equal(await reconcile(tracker, data), 'unchanged');
});

test('ambiguous issue creation response never triggers a duplicate POST', async () => {
  const data = await report();
  const tracker = new MemoryTracker();
  tracker.loseCreateResponse = true;
  await assert.rejects(() => reconcile(tracker, data), /Response lost/);
  assert.equal(await reconcile(tracker, data), 'unchanged');
  assert.deepEqual(tracker.events, ['reserve', 'create']);
});

test('interruption before create fails closed while a durable reservation exists', async () => {
  const data = await report();
  const tracker = new MemoryTracker();
  tracker.rejectBeforeCreate = true;
  await assert.rejects(() => reconcile(tracker, data), /Create failed/);
  tracker.rejectBeforeCreate = false;
  await assert.rejects(() => reconcile(tracker, data), /already reserved/);
  assert.deepEqual(tracker.events, ['reserve']);
});

test('audit and parse failures cannot reconcile an existing issue', async () => {
  const data = await report();
  const tracker = new MemoryTracker();
  await reconcile(tracker, data);
  const before = structuredClone(tracker.issue);
  const config = configFor();
  async function run(load: Parameters<typeof scan>[2]): Promise<void> {
    for (const result of await scan(config, undefined, load)) await reconcile(tracker, result);
  }
  await assert.rejects(() => run(async () => { throw new Error('upstream timed out'); }), /timed out/);
  await assert.rejects(() => run(async () => ({
    base: { ...baseline, commit: sha('a') }, head: current,
  })), /baseline differs/);
  await assert.rejects(() => run(async () => ({
    base: baseline, head: snapshot('2', { 'docs/en/start.md': '# Start' }),
  })), /Required upstream file missing/);
  config.locales.push({ id: 'ja', surfaces: [{
    kind: 'dictionary', spec: { surface: 'broken', source: 'absent.ts', target: 'other.ts', format: 'json' },
  }], exclude: [], acknowledged: new Set() });
  await assert.rejects(() => run(async () => ({ base: baseline, head: current })), /absent\.ts/);
  assert.deepEqual(tracker.issue, before);
  assert.deepEqual(tracker.events, ['reserve', 'create']);
});

test('labels, markers and pull request filtering protect issue ownership', async () => {
  const tracker = new MemoryTracker();
  const data = await report();
  await reconcile(tracker, data);
  tracker.issue!.labels = [];
  await assert.rejects(() => reconcile(tracker, data), /identity is inconsistent/);
  tracker.issue!.labels = ['ocr-translation-watcher:id'];
  const issue = structuredClone(tracker.issue!);
  const duplicate = Object.assign(new MemoryTracker(), { list: async () => [issue, { ...issue, number: 20 }] });
  await assert.rejects(() => reconcile(duplicate, data), /Multiple tracking issue candidates/);
  const pr = Object.assign(new MemoryTracker(), { list: async () => [issue, { ...issue, number: 20, pullRequest: true }] });
  assert.equal(await reconcile(pr, data), 'unchanged');
  tracker.issue!.body = tracker.issue!.body!.replace(/<!-- findings:.+ -->/, '');
  await assert.rejects(() => reconcile(tracker, data), /missing its findings marker/);
});

test('GitHub adapter checks pagination and suppresses upstream credentials or response contents in errors', async () => {
  const requests: { url: string; method: string }[] = [];
  const mock: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, method: init!.method! });
    assert.equal(init?.redirect, 'error');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer secret-token');
    if (url.endsWith('/labels')) return new Response('conflict', { status: 422 });
    if (url.endsWith('/issues/2')) return new Response('echo secret-token', { status: 500 });
    if (url.endsWith('page=1')) return Response.json([{
      number: 1, labels: [], body: null, state: 'closed', pull_request: {},
    }], { headers: { link: '<https://example.test/>; rel="next"' } });
    return Response.json([{ number: 2, labels: [{ name: 'test' }], body: '', state: 'open' }]);
  };
  assert.throws(() => new GitHubTracker('ALIBABA/open-code-review', 'alibaba/open-code-review', 'secret-token', mock),
    /distinct from upstream/);
  const tracker = new GitHubTracker('maintainer/tracker', 'alibaba/open-code-review', 'secret-token', mock);
  assert.deepEqual((await tracker.list()).map(issue => [issue.number, issue.pullRequest]), [[1, true], [2, false]]);
  assert.equal(await tracker.reserve('test'), false);
  await assert.rejects(() => tracker.update(2, { state: 'closed' }), (error: unknown) => {
    assert.match(String(error), /HTTP 500/);
    assert.doesNotMatch(String(error), /secret-token/);
    return true;
  });
  assert.equal(requests.length, 4);
  assert.ok(requests.every(request => request.url.startsWith('https://api.github.com/repos/maintainer/tracker/')));
  await assert.rejects(() => new GitHubTracker('maintainer/tracker', 'alibaba/open-code-review', 'token',
    async () => Response.json([{ number: 3 }])).list(), /incomplete/i);
});

test('issue body caps GitHub payloads and escapes source-controlled text', async () => {
  const data = await report();
  const path = 'docs/en/file (1).md';
  const unsafe = '<!-- findings:bad --> @someone [bait](https://example.org)';
  const items = Array.from({ length: 1_000 }, (_, index) => finding({
    kind: 'source-string-changed', certainty: 'review', surface: 'test', subject: index + ' ' + unsafe,
    source: { path, line: 1 }, target: { path, line: 2 },
    after: { path, line: 1, value: unsafe },
  }));
  const output = renderIssue({ ...data, findings: items });
  assert.ok(Buffer.byteLength(output.body) < 60_000);
  assert.match(output.body, /additional finding/);
  assert.match(output.body, /file%20%281%29\.md\?plain=1#L1/);
  assert.doesNotMatch(output.body, /@someone|\[bait\]|<!-- findings:bad/);
  assert.ok(output.body.includes('Updates requiring review (1,000)'));
  assert.ok(output.body.endsWith('</details>\n'));
});

test('a successful issue POST must retain its ownership label', async () => {
  const data = await report();
  const label = 'ocr-translation-watcher:id';
  const body = renderIssue(data).body;
  let labelPresent = true;
  const tracker = new GitHubTracker('maintainer/tracker', data.upstream, 'fixture-token', async () =>
    Response.json({ number: 17, body, labels: labelPresent ? [{ name: label }] : [] }, { status: 201 }));
  await tracker.create({ title: 'Translation maintenance', body, labels: [label] });
  labelPresent = false;
  await assert.rejects(() => tracker.create({ title: 'Translation maintenance', body, labels: [label] }),
    /ownership of created issue #17/);
});
