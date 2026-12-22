import { addedArticles, inspect } from './detect.js';
import { fetchSnapshots } from './git.js';
import { describeCoverage } from './ocr.js';
import { countMarkdownWords, countWords } from './markdown.js';
import { required } from './model.js';
import type { Finding } from './model.js';
import type { Config } from './config.js';
import type { Report } from './issues.js';

export async function scan(config: Config, local?: { path: string; ref?: string }, load = fetchSnapshots): Promise<Report[]> {
  const { base, head } = await load(config, local);
  if (base.commit !== config.baseline) throw new Error('Read baseline differs from the configured SHA');
  const documentWords = new Map<string, number>();
  function withSourceWords(item: Finding): Finding {
    const path = item.sourceDocument;
    if (!path) return { ...item, sourceWords: countWords(item.after?.value ?? '') };
    let count = documentWords.get(path);
    if (count === undefined) {
      count = countMarkdownWords(required(head, path));
      documentWords.set(path, count);
    }
    return { ...item, sourceWords: count };
  }
  return config.locales.map(locale => {
    const { findings, coverage } = inspect(base, head, locale.surfaces, locale.exclude, locale.acknowledged);
    describeCoverage(coverage, locale.surfaces);
    return {
      upstream: config.upstream.repo, base: base.commit, head: head.commit, locale: locale.id, coverage,
      newArticles: addedArticles(base, head, locale.surfaces, locale.exclude),
      findings: findings.map(withSourceWords),
    };
  });
}
