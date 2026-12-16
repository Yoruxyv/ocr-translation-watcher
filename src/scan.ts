import { addedArticles, detect } from './detect.js';
import { fetchSnapshots } from './git.js';
import type { Config } from './config.js';
import type { Report } from './issues.js';

export async function scan(config: Config, local?: { path: string; ref?: string }, load = fetchSnapshots): Promise<Report[]> {
  const { base, head } = await load(config, local);
  if (base.commit !== config.baseline) throw new Error('Read baseline differs from the configured SHA');
  return config.locales.map(locale => ({
    upstream: config.upstream.repo, base: base.commit, head: head.commit, locale: locale.id,
    newArticles: addedArticles(base, head, locale.surfaces, locale.exclude),
    findings: detect(base, head, locale.surfaces, locale.exclude, locale.acknowledged),
  }));
}
