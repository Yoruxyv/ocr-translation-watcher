import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { commitPattern, localePattern, repoPattern } from './model.js';
import type { Format, Surface } from './model.js';
import { ocrSurface } from './ocr.js';

export type LocaleConfig = { id: string; surfaces: Surface[]; exclude: string[]; acknowledged: Set<string> };
export type Config = {
  upstream: { repo: string; branch: string };
  baseline: string;
  tracker?: string;
  locales: LocaleConfig[];
};

type ObjectValue = Record<string, unknown>;
function object(value: unknown, fields: string[], context: string): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object: ' + context);
  if (Object.keys(value).some(key => !fields.includes(key))) throw new Error('Unknown field in ' + context);
  return value as ObjectValue;
}
function str(value: unknown, pattern: RegExp, context: string): string {
  if (typeof value !== 'string' || !value.isWellFormed() || !pattern.test(value)) throw new Error('Invalid ' + context);
  return value;
}
function list(value: unknown, context: string): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected list: ' + context);
  return value;
}
const plain = /^[^\u0000-\u001f\u007f]+$/;
const selector = /^[A-Za-z_$][\w$]*(?:\/[A-Za-z0-9_$-]+)?$/;
const idPattern = /^[a-z][a-z0-9-]{1,63}$/;

function repoPath(value: unknown, tree: boolean): string {
  const path = str(value, plain, 'repository path');
  const segments = (tree ? path.replace(/\/$/, '') : path).split('/');
  if (path.includes('\\') || segments.some(segment => !segment || segment === '.' || segment === '..')
    || (!tree && posix.isAbsolute(path))) throw new Error('Invalid repository path');
  return tree ? segments.join('/') + '/' : path;
}

function customSurface(input: unknown): Surface {
  const spec = object(input, ['name', 'kind', 'source', 'target', 'format', 'sourceSelector', 'targetSelector', 'tree'], 'custom surface');
  const kind = str(spec.kind, /^(dictionary|documents)$/, 'surface kind');
  const surface = str(spec.name, idPattern, 'surface name');
  if (spec.tree !== undefined && typeof spec.tree !== 'boolean') throw new Error('Invalid tree flag');
  const tree = spec.tree === true;
  const source = repoPath(spec.source, tree);
  const target = repoPath(spec.target, tree);
  if (kind === 'documents') {
    if (spec.format || spec.sourceSelector || spec.targetSelector || source === target
      || (tree && (source.startsWith(target) || target.startsWith(source)))) throw new Error('Invalid document surface');
    return { kind, spec: { surface, source, target, tree } };
  }
  if (tree) throw new Error('A dictionary surface requires files');
  const format = str(spec.format, /^(ts|json|properties|kotlin)$/, 'dictionary format') as Format;
  const pair = { surface, source, target, format };
  if (format === 'ts' || format === 'kotlin') {
    const pattern = format === 'ts' ? selector : /^[A-Z][A-Z0-9_]*$/;
    const sourceSelector = str(spec.sourceSelector, pattern, 'source selector');
    const targetSelector = str(spec.targetSelector, pattern, 'target selector');
    if (source === target && sourceSelector === targetSelector) throw new Error('Source and target must differ');
    return { kind: 'dictionary', spec: { ...pair, sourceSelector, targetSelector } };
  }
  if (source === target || spec.sourceSelector || spec.targetSelector) throw new Error('Invalid dictionary surface');
  return { kind: 'dictionary', spec: pair };
}

export function resolveActionsTracker(config: Config, env: NodeJS.ProcessEnv): string {
  const repository = env.GITHUB_REPOSITORY?.toLowerCase();
  const ref = env.GITHUB_REF ?? '';
  const workflow = env.GITHUB_WORKFLOW_REF ?? '';
  const workflowPath = repository + '/.github/workflows/watch.yml@';
  if (!repository || !repoPattern.test(repository) || env.GITHUB_ACTIONS !== 'true'
    || (env.GITHUB_EVENT_NAME !== 'schedule' && env.GITHUB_EVENT_NAME !== 'workflow_dispatch')
    || !ref.startsWith('refs/heads/') || workflow.slice(workflowPath.length) !== ref
    || workflow.slice(0, workflowPath.length).toLowerCase() !== workflowPath) {
    throw new Error('Apply requires a scheduled or manually dispatched watcher workflow');
  }
  if (repository === config.upstream.repo) throw new Error('Tracker repository must differ from upstream');
  if (config.tracker && repository !== config.tracker) {
    throw new Error('Configured tracker must match the repository running the watcher');
  }
  return repository;
}

export async function readConfig(path: string): Promise<Config> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(path, 'utf8')); }
  catch { throw new Error('Cannot read configuration JSON'); }
  return parseConfig(raw);
}

export function parseConfig(raw: unknown): Config {
  const root = object(raw, ['version', 'upstream', 'baseline', 'tracker', 'locales'], 'config');
  if (root.version !== 1) throw new Error('Unsupported configuration version');
  const upstream = object(root.upstream, ['repo', 'branch'], 'upstream');
  const repo = str(upstream.repo, repoPattern, 'upstream repository').toLowerCase();
  const tracker = root.tracker === undefined ? undefined : str(root.tracker, repoPattern, 'tracker').toLowerCase();
  if (tracker === repo) throw new Error('Tracker repository must differ from upstream');
  const branch = str(upstream.branch, /^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'upstream branch');
  if (branch.includes('..') || branch.split('/').some(part =>
    !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock')
  )) throw new Error('Invalid upstream branch');
  const baseline = str(root.baseline, commitPattern, 'baseline commit SHA');
  const seen = new Set<string>();
  const locales = list(root.locales, 'locales').map((rawLocale): LocaleConfig => {
    const item = object(rawLocale, ['id', 'regional', 'surfaces', 'exclude', 'acknowledged'], 'locale');
    const id = str(item.id, localePattern, 'canonical lowercase locale ID');
    if (id === 'en' || seen.has(id)) throw new Error('Each target locale must be unique and differ from en');
    seen.add(id);
    const regional = item.regional === undefined ? undefined
      : str(item.regional, /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,8})*$/, 'regional locale');
    const surfaces = list(item.surfaces, 'surfaces').map(value =>
      typeof value === 'string' ? ocrSurface(value, id, regional) : customSurface(value));
    if (!surfaces.length || new Set(surfaces.map(surface => surface.spec.surface)).size !== surfaces.length) {
      throw new Error('Each locale needs distinct enabled surfaces');
    }
    return {
      id, surfaces,
      exclude: list(item.exclude ?? [], 'exclude').map(entry => str(entry, plain, 'exclusion glob')),
      acknowledged: new Set(list(item.acknowledged ?? [], 'acknowledged').map(entry =>
        str(entry, /^[a-f0-9]{64}$/, 'acknowledgment fingerprint'))),
    };
  });
  if (!locales.length) throw new Error('Configure at least one locale');
  return { upstream: { repo, branch }, baseline, tracker, locales };
}
