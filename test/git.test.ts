import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { resolveActionsTracker } from '../src/config.js';
import { fetchSnapshots } from '../src/git.js';
import { scan } from '../src/scan.js';
import { baseline, configFor, currentFiles, sha, sourceJson } from './fixtures.js';

test('reads immutable real Git snapshots, rejects missing Git refs and leaves dirty files alone', async t => {
  const path = await mkdtemp(join(tmpdir(), 'ocr-watcher-test-'));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 3 }));
  const git = (args: string[]) => execFileSync('git', args, {
    cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const files = async (contents: Iterable<[string, string]>) => {
    for (const [name, value] of contents) {
      const file = join(path, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, value);
    }
  };
  git(['init', '-q', '--initial-branch=main']);
  git(['config', 'user.name', 'Fixture']);
  git(['config', 'user.email', 'fixture@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'core.autocrlf', 'false']);
  await files(baseline.files);
  git(['add', '.']);
  git(['commit', '-qm', 'Baseline']);
  const base = git(['rev-parse', 'HEAD']);
  git(['commit', '--allow-empty', '-qm', 'Intermediate commit']);
  await files(Object.entries(currentFiles));
  git(['add', '.']);
  git(['commit', '-qm', 'Translation drift']);
  const current = git(['rev-parse', 'HEAD']);
  await writeFile(join(path, sourceJson), 'ignored dirty worktree');
  const config = configFor(base);
  const [report] = await scan(config, { path });
  assert.equal(report?.base, base);
  assert.equal(report?.head, current);
  assert.equal(report?.findings.length, 6);
  assert.equal(report?.newArticles?.length, 1);
  assert.match(git(['status', '--short']), /locale\/en\.json/);
  await assert.rejects(() => scan(configFor(sha('a')), { path }), /resolve snapshot failed/);
  await assert.rejects(() => scan(config, { path, ref: 'refs/heads/absent' }), /resolve snapshot failed/);

  const tree = git(['rev-parse', 'HEAD^{tree}']);
  const fork = git(['commit-tree', tree, '-p', base, '-m', 'Divergent history']);
  git(['update-ref', 'refs/heads/divergent', fork]);
  await assert.rejects(() => scan(configFor(fork), { path }), /verify baseline ancestry/);
  await assert.rejects(() => scan(configFor(current), { path, ref: 'refs/heads/divergent' }), /verify baseline ancestry/);

  git(['config', 'uploadpack.allowFilter', 'true']);
  git(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const rest = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  const upstream = pathToFileURL(path).href;
  const loadRemote = (settings: ReturnType<typeof configFor>) => fetchSnapshots(settings, undefined, upstream);
  const [remote] = await scan(config, undefined, loadRemote);
  assert.deepEqual(remote, report);
  const [sameCommit] = await scan(configFor(current), undefined, loadRemote);
  assert.equal(sameCommit?.head, current);
  assert.equal(sameCommit?.base, current);
  await assert.rejects(() => scan(configFor(fork), undefined, loadRemote), /verify baseline ancestry/);
  await assert.rejects(() => scan(configFor(sha('a')), undefined, loadRemote), /fetch upstream branch and baseline/);

  assert.equal(rest.mock.callCount(), 0, 'Remote ancestry checks must use Git alone');

  git(['replace', base, current]);
  assert.equal((await scan(config, { path }))[0]?.findings.length, 6);

  const configFile = join(path, 'config.json');
  await writeFile(configFile, JSON.stringify({
    version: 1, upstream: config.upstream, baseline: base, locales: [{ id: 'id', surfaces: [{
      name: 'strings', kind: 'dictionary', format: 'json', source: 'locale/en.json', target: 'locale/id.json',
    }] }],
  }));
  const command = [resolve('dist/src/cli.js'), '--config', configFile];
  const output = execFileSync(process.execPath, [...command, '--json', '--local-upstream', path], { encoding: 'utf8' });
  assert.equal(JSON.parse(output)[0].findings.length, 4);
  assert.throws(() => execFileSync(process.execPath, [...command, '--apply'], { stdio: ['ignore', 'pipe', 'pipe'] }),
    /Apply requires a scheduled or manually dispatched watcher workflow/);
});

test('the hosted tracker defaults to the workflow repository and respects explicit pins', () => {
  const config = configFor();
  const fork = 'translator/watcher';
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'Translator/watcher',
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'Translator/watcher/.github/workflows/watch.yml@refs/heads/main',
  };
  const automatic = { ...config, tracker: undefined };
  assert.equal(resolveActionsTracker(automatic, env), fork);
  assert.equal(resolveActionsTracker({ ...config, tracker: fork }, env), fork);
  assert.throws(() => resolveActionsTracker(config, env), /Configured tracker must match/);
  assert.throws(() => resolveActionsTracker(automatic, { ...env, GITHUB_EVENT_NAME: 'pull_request_target' }),
    /Apply requires/);
  assert.throws(() => resolveActionsTracker(automatic, { ...env, GITHUB_REF: 'refs/heads/other' }),
    /Apply requires/);
});

test('the shipped configuration refuses apply even in an Alibaba workflow context', () => {
  const upstream = 'alibaba/open-code-review';
  assert.throws(() => execFileSync(process.execPath, [resolve('dist/src/cli.js'), '--apply'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: upstream,
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_WORKFLOW_REF: upstream + '/.github/workflows/watch.yml@refs/heads/main',
      GH_TOKEN: 'fixture-token',
    },
  }), /Tracker repository must differ from upstream/);
});
