import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { includesPath } from './detect.js';
import { commitPattern } from './model.js';
import type { Snapshot } from './model.js';
import type { Config } from './config.js';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const MAX_OUTPUT = 64 * 1024 * 1024;
function git(cwd: string | undefined, operation: string, args: string[], input?: string): Buffer {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !name.startsWith('GIT_') && !['GH_TOKEN', 'GITHUB_TOKEN'].includes(name)));
  const result = spawnSync('git', args, {
    cwd, input, env: {
      ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
    },
    timeout: 180_000, maxBuffer: MAX_OUTPUT, windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const reason = (result.error as NodeJS.ErrnoException | undefined)?.code ?? 'exit ' + result.status;
    throw new Error('Git ' + operation + ' failed (' + reason + ')');
  }
  return result.stdout;
}

function snapshot(cwd: string, ref: string, needed: (path: string) => boolean): Snapshot {
  const commit = git(cwd, 'resolve snapshot', ['rev-parse', '--verify', ref + '^{commit}']).toString().trim();
  if (!commitPattern.test(commit)) throw new Error('Expected a SHA-1 upstream Git commit');
  const listing = git(cwd, 'list snapshot', ['ls-tree', '-rz', '--full-tree', commit]);
  const selected: { path: string; oid: string }[] = [];
  // Git permits arbitrary bytes in filenames. Decode selected text strictly, while unrelated paths
  // can be ignored even if their filenames are outside the localization convention.
  for (const row of listing.toString('utf8').split('\0')) {
    if (!row) continue;
    const tab = row.indexOf('\t');
    const path = row.slice(tab + 1);
    if (!needed(path)) continue;
    const fields = row.slice(0, tab).split(' ');
    if (tab < 0 || fields[1] !== 'blob' || !['100644', '100755'].includes(fields[0]!)
      || !commitPattern.test(fields[2]!)) {
      throw new Error('Unsupported Git tree entry in localization input: ' + path);
    }
    selected.push({ path, oid: fields[2]! });
  }
  const files = new Map<string, string>();
  if (!selected.length) return { commit, files };
  const bytes = git(cwd, 'read snapshot blobs', ['cat-file', '--batch'], selected.map(entry => entry.oid).join('\n') + '\n');
  let position = 0;
  for (const { path, oid } of selected) {
    const nl = bytes.indexOf(10, position);
    const header = nl < 0 ? [] : bytes.toString('ascii', position, nl).split(' ');
    const size = Number(header[2]);
    const end = nl + 1 + size;
    if (header[0] !== oid || header[1] !== 'blob' || !Number.isSafeInteger(size) || size < 0
      || end >= bytes.length || bytes[end] !== 10) {
      throw new Error('Incomplete Git blob response for ' + path);
    }
    try { files.set(path, utf8.decode(bytes.subarray(nl + 1, end))); }
    catch { throw new Error('Upstream localization file is not UTF-8: ' + path); }
    position = end + 1;
  }
  if (position !== bytes.length) throw new Error('Unexpected Git blob response data');
  return { commit, files };
}

export async function verifyRemoteBaseline(repo: string, base: string, head: string, request: typeof fetch = fetch) {
  if (base === head) return;
  // The shallow transfer provides both trees without the commit history needed for merge-base.
  let response: Response;
  try {
    response = await request('https://api.github.com/repos/' + repo + '/compare/' + base + '...' + head + '?per_page=1', {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
  } catch {
    throw new Error('Could not verify upstream baseline ancestry');
  }
  if (!response.ok) {
    throw new Error('Could not verify upstream baseline ancestry (HTTP ' + response.status + ')');
  }
  const comparison: { status?: string; merge_base_commit?: { sha?: string } } | null =
    await response.json().catch(() => null);
  if (comparison?.status !== 'ahead' || comparison.merge_base_commit?.sha !== base) {
    throw new Error('Baseline ancestry could not be established for the watched upstream commit');
  }
}

export async function fetchSnapshots(config: Config, local?: { path: string; ref?: string }) {
  const surfaces = config.locales.flatMap(locale => locale.surfaces);
  const needed = (path: string) => includesPath(surfaces, path);
  if (local) {
    const path = resolve(local.path);
    const ref = local.ref ?? 'refs/heads/' + config.upstream.branch;
    if (!/^refs\/(?:heads|remotes)\/[A-Za-z0-9._/-]+$/.test(ref)) throw new Error('Invalid local Git ref');
    const base = snapshot(path, config.baseline, needed);
    const head = snapshot(path, ref, needed);
    if (base.commit !== head.commit) {
      git(path, 'verify baseline ancestry (an ancestor and sufficient local history are required)',
        ['merge-base', '--is-ancestor', base.commit, head.commit]);
    }
    return { base, head };
  }
  const directory = await mkdtemp(join(tmpdir(), 'ocr-translation-watcher-'));
  try {
    git(directory, 'initialize temporary repository', ['init', '--bare', '--quiet']);
    git(directory, 'fetch upstream branch and baseline', [
      '-c', 'http.followRedirects=false', '-c', 'credential.helper=', 'fetch', '--quiet', '--no-tags', '--depth=1',
      '--', 'https://github.com/' + config.upstream.repo + '.git',
      '+refs/heads/' + config.upstream.branch + ':refs/watcher/head',
      '+' + config.baseline + ':refs/watcher/base',
    ]);
    const base = snapshot(directory, 'refs/watcher/base', needed);
    const head = snapshot(directory, 'refs/watcher/head', needed);
    await verifyRemoteBaseline(config.upstream.repo, base.commit, head.commit);
    return { base, head };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
