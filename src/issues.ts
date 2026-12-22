import type { Coverage } from './detect.js';
import { digest, lexical, localePattern, repoPattern } from './model.js';
import type { Finding, FindingKind, Site } from './model.js';

export type Issue = { number: number; body: string | null; state: 'open' | 'closed'; labels: string[]; pullRequest: boolean };
type IssueWrite = { title?: string; body?: string; state?: 'open' | 'closed'; state_reason?: 'completed' | 'reopened' };

export interface Tracker {
  list(): Promise<Issue[]>;
  reserve(label: string): Promise<boolean>;
  create(data: { title: string; body: string; labels: string[] }): Promise<void>;
  update(number: number, data: IssueWrite): Promise<void>;
}

export class GitHubTracker implements Tracker {
  readonly #prefix: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor(repo: string, upstream: string, token: string, request: typeof fetch = fetch) {
    if (!repoPattern.test(repo) || !repoPattern.test(upstream) || repo.toLowerCase() === upstream.toLowerCase()) {
      throw new Error('GitHub issue destination must be a valid repository distinct from upstream');
    }
    if (!token || /\s/.test(token)) throw new Error('A GitHub Actions token is required');
    this.#prefix = 'https://api.github.com/repos/' + repo.toLowerCase();
    this.#token = token;
    this.#fetch = request;
  }

  async #request(method: string, path: string, body?: object, conflict = false): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(this.#prefix + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: {
          Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + this.#token,
          'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error('GitHub ' + method + ' request failed or timed out');
    }
    if (!response.ok && !(conflict && response.status === 422)) {
      await response.body?.cancel();
      throw new Error('GitHub ' + method + ' rejected the request (HTTP ' + response.status + ')');
    }
    return response;
  }

  async list(): Promise<Issue[]> {
    const issues: Issue[] = [];
    const numbers = new Set<number>();
    for (let page = 1; page <= 1_000; page++) {
      const response = await this.#request('GET', '/issues?state=all&sort=created&direction=asc&per_page=100&page=' + page);
      const data: unknown = await response.json().catch(() => null);
      if (!Array.isArray(data) || data.length > 100) throw new Error('Invalid GitHub issue listing');
      for (const item of data) {
        if (!item || !Number.isSafeInteger(item.number) || item.number < 1 || numbers.has(item.number)
          || (item.body !== null && typeof item.body !== 'string') || !['open', 'closed'].includes(item.state)
          || !Array.isArray(item.labels) || item.labels.some((label: unknown) =>
            typeof label !== 'object' || label === null || typeof (label as { name?: unknown }).name !== 'string')) {
          throw new Error('Incomplete or inconsistent GitHub issue listing');
        }
        numbers.add(item.number);
        issues.push({ number: item.number, body: item.body, state: item.state,
          labels: item.labels.map((label: { name: string }) => label.name), pullRequest: 'pull_request' in item });
      }
      const hasNext = /\brel="next"/.test(response.headers.get('link') ?? '');
      if (!hasNext && data.length < 100) return issues;
    }
    throw new Error('GitHub issue listing exceeds the supported pagination limit');
  }

  async reserve(name: string): Promise<boolean> {
    const result = await this.#request('POST', '/labels', {
      name, color: '1d76db', description: 'Persistent translation issue creation reservation. Retain this label.',
    }, true);
    const created = result.status === 201;
    await result.body?.cancel();
    if (!created && result.status !== 422) throw new Error('Unexpected GitHub label reservation response');
    return created;
  }

  async create(data: { title: string; body: string; labels: string[] }): Promise<void> {
    const response = await this.#request('POST', '/issues', data);
    if (response.status !== 201) throw new Error('Unexpected GitHub issue creation response');
    const created: { number?: number; body?: string; labels?: { name: string }[] } | null =
      await response.json().catch(() => null);
    const number = created?.number;
    const labels = created?.labels;
    const marker = typeof created?.body === 'string' ? created.body.split('\n', 1)[0]?.trimEnd() : undefined;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1
      || marker !== data.body.split('\n', 1)[0]
      || !Array.isArray(labels) || !data.labels.every(name => labels.some(label => label?.name === name))) {
      const issue = Number.isSafeInteger(number) ? ' #' + number : '';
      throw new Error('Could not verify ownership of created issue' + issue + '; inspect the tracker before recovery');
    }
  }

  async update(number: number, data: IssueWrite): Promise<void> {
    const response = await this.#request('PATCH', '/issues/' + number, data);
    await response.body?.cancel();
    if (response.status !== 200) throw new Error('Unexpected GitHub issue update response');
  }
}

export type Report = {
  upstream: string; base: string; head: string; locale: string;
  coverage: Coverage[]; findings: Finding[]; newArticles: { surface: string; path: string }[];
};

const tasks: Record<FindingKind, string> = {
  'missing-key': 'Add a translation for',
  'obsolete-key': 'Remove the obsolete translation for',
  'placeholder-mismatch': 'Match the source placeholders in',
  'source-string-changed': 'Review the translation of',
  'missing-document': 'Translate the missing document',
  'new-document': 'Translate the new article',
  'obsolete-document': 'Check whether to remove the retired localized article',
  'document-section-changed': 'Review the changed section in',
  'markdown-structure': 'Check Markdown structure in',
  'missing-registration': 'Register the localized article',
  'obsolete-registration': 'Remove the obsolete article registration',
};
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function snippet(value: string): string {
  const characters = Array.from(value.slice(0, 362));
  return characters.slice(0, 180).join('').replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ') + (characters.length > 180 ? '…' : '');
}
const inlineCode = (value: string) => '<code>' + escape(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')).replace(/[@#*_\[\]`\\|]/g,
  character => '&#' + character.charCodeAt(0) + ';') + '</code>';
const code = (value: string) => inlineCode(snippet(value));
const labelFor = (locale: string) => 'ocr-translation-watcher:' + locale;
const markerFor = (locale: string) => '<!-- ocr-translation-watcher:v1:' + locale + ' -->';

function changeExcerpt(before?: string, after?: string): string[] {
  if (before && after) {
    let index = 0;
    const prefixLimit = Math.min(before.length, after.length);
    while (index < prefixLimit && before[index] === after[index]) index++;
    let end = 0;
    while (end < prefixLimit - index && before.at(-1 - end) === after.at(-1 - end)) end++;
    const excerpt = (text: string) => (index > 24 ? '…' : '')
      + text.slice(Math.max(0, index - 24), Math.min(text.length, Math.max(index + 24, text.length - end)))
      + (end > 24 ? '…' : '');
    return ['− ' + code(excerpt(before)), '+ ' + code(excerpt(after))];
  }
  return before !== undefined ? ['− ' + code(before)] : after !== undefined ? ['+ ' + code(after)] : [];
}

const layoutVersion = 3;
const number = new Intl.NumberFormat('en-US').format;
const count = (n: number, noun: string) => number(n) + ' ' + noun + (n === 1 ? '' : 's');
const missingTranslation = (item: Finding) =>
  item.kind === 'missing-key' || item.kind === 'missing-document' || item.kind === 'new-document';

function translationStatus(area: Coverage, items: Finding[]): string {
  if (area.kind === 'excluded' && !items.length) return '⏭️ Excluded';
  const missing = items.filter(missingTranslation).length;
  const fixes = items.filter(item => item.certainty === 'confirmed').length - missing;
  let status: string;
  if (area.kind === 'dictionary') status = missing ? count(missing, 'missing key') : 'No missing keys';
  else if (area.total) status = number(area.total - missing) + '/' + number(area.total) + (area.total === 1 ? ' article present' : ' articles present');
  else status = missing ? 'Translation missing' : 'Translation available';
  if (fixes) status += ' · ' + number(fixes) + (fixes === 1 ? ' fix required' : ' fixes required');
  return (missing || fixes ? '⚠️ ' : '✅ ') + status;
}

function overview(report: Report, groups: Map<string, Finding[]>): string {
  const missing = report.findings.filter(missingTranslation);
  const keys = missing.filter(item => item.kind === 'missing-key').length;
  const docs = missing.length - keys;
  const reviews = report.findings.filter(item => item.certainty === 'review').length;
  const fixes = report.findings.length - missing.length - reviews;
  let language = report.locale;
  try {
    language = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' }).of(report.locale) ?? language;
  } catch { /* Custom locale identifiers may not be BCP 47 tags. */ }
  let text = '## ' + (report.locale === 'id' ? '🇮🇩 ' : '') + language + ' translation status\n\n';
  if (!report.coverage.some(area => area.kind !== 'excluded') && !report.findings.length) {
    return text + 'No translations are in scope for this scan.\n';
  }
  if (missing.length) {
    const work = [keys && count(keys, 'key'), docs && count(docs, 'document')].filter(Boolean).join(' and ');
    const words = missing.reduce((sum, item) => sum + (item.sourceWords ?? 0), 0);
    text += '📝 **Translate ' + work + '.**' + (words ? ' ' + count(words, 'source word') + ' in missing translations.' : '') + '\n';
  } else if (report.findings.length) {
    text += '✅ **No new keys or documents to translate.**\n';
  } else {
    text += '✅ **All tracked translation checks passed.** All tracked findings are resolved.\n';
  }

  text += '\n### Translation overview\n\n| Category | Coverage | Review items |\n| --- | --- | ---: |\n';
  let rows = 0;
  for (const area of report.coverage) {
    const items = groups.get(area.surface) ?? [];
    const review = items.filter(item => item.certainty === 'review').length;
    const row = '| ' + (area.label ?? inlineCode(area.surface)) + ' | ' + translationStatus(area, items)
      + ' | ' + (area.kind === 'excluded' && !items.length ? '—' : number(review)) + ' |\n';
    if (Buffer.byteLength(text) + Buffer.byteLength(row) > 8_000) break;
    text += row;
    rows++;
  }
  if (rows < report.coverage.length) text += '\nSee the JSON report for the remaining categories.\n';
  if (fixes) text += '\n**Other confirmed issues to fix** · ' + number(fixes) + '\n';
  if (reviews) {
    text += '\n### ⚠️ Updates requiring review (' + number(reviews) + ')\n\n'
      + 'Check the existing translations against the English source. One document can have several review items.\n';
  }
  return text;
}

export function renderIssue(report: Report): { title: string; body: string; digest: string; layoutMarker: string } {
  const signature = digest(report.findings.map(item => item.fingerprint).sort(lexical));
  const groups = new Map<string, Finding[]>();
  for (const item of report.findings) {
    const group = groups.get(item.surface);
    if (group) group.push(item);
    else groups.set(item.surface, [item]);
  }
  const summary = overview(report, groups);
  const layoutMarker = '<!-- layout:v' + layoutVersion + ':' + digest(summary) + ' -->';
  const base = 'https://github.com/' + report.upstream;
  const blob = (site: Site, commit: string) => base + '/blob/' + commit + '/'
    + site.path.split('/').map(segment => encodeURIComponent(segment).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
    + (/\.mdx?$/i.test(site.path) ? '?plain=1' : '') + '#L' + site.line;
  const title = 'Translation maintenance · ' + report.locale;
  let body = [
    markerFor(report.locale), '<!-- findings:' + signature + ' -->', layoutMarker, '',
    summary,
    '[Upstream snapshot](' + base + '/commit/' + report.head + ') · [Review baseline](' + base + '/commit/' + report.base
      + ') · [Source diff](' + base + '/compare/' + report.base + '...' + report.head + ')',
    '',
  ].join('\n');
  if (!report.findings.length) return { title, body, digest: signature, layoutMarker };

  body += '\n<details>\n<summary>View affected items and suggested actions (' + number(report.findings.length) + ')</summary>\n';
  if (report.findings.some(item => item.certainty === 'review')) {
    body += '\nAfter checking a review item, add its fingerprint to the locale’s <code>acknowledged</code> list in <code>watcher.config.json</code>.\n';
  }

  let shown = 0;
  let bytes = Buffer.byteLength(body);
  surfaces: for (const [surface, items] of groups) {
    let heading = '\n### ' + surface + '\n\n| Status | Finding | Source | Target |\n| --- | --- | --- | --- |\n';
    for (const item of items) {
      const showCurrent = !['obsolete-document', 'obsolete-key', 'obsolete-registration'].includes(item.kind)
        && (item.kind !== 'document-section-changed' || item.after !== undefined);
      const refs = [showCurrent ? '[Current](' + blob(item.source, report.head) + ')'
        : '[Snapshot](' + base + '/commit/' + report.head + ')'];
      if (item.before) refs.push('[Previous](' + blob(item.before, report.base) + ')');
      const target = [inlineCode(item.target.path)];
      if (!['missing-document', 'new-document'].includes(item.kind) && (item.kind !== 'missing-key' || item.target.line > 1)) {
        target.push('[Open](' + blob(item.target, report.head) + ')');
      }
      const summary = [
        tasks[item.kind] + ' ' + code(item.subject),
        ...(item.detail ? [code(item.detail)] : []),
        ...changeExcerpt(item.before?.value, item.after?.value),
        ...(item.certainty === 'review' ? ['Fingerprint ' + inlineCode(item.fingerprint)] : []),
      ];
      const row = '| ' + (item.certainty === 'confirmed' ? 'Confirmed' : 'Review') + ' | ' + summary.join('<br>')
        + ' | ' + refs.join('<br>') + ' | ' + target.join('<br>') + ' |\n';
      bytes += Buffer.byteLength(heading) + Buffer.byteLength(row);
      if (bytes > 58_000) break surfaces;
      body += heading + row;
      heading = '';
      shown++;
    }
  }
  if (shown < report.findings.length) {
    body += '\n**' + (report.findings.length - shown) + ' additional finding(s).** See the latest workflow report '
      + 'or rerun the local CLI with --json for the full details.\n';
  }
  body += '\n</details>\n';
  return { title, body, digest: signature, layoutMarker };
}

export async function reconcile(tracker: Tracker, report: Report): Promise<'unchanged' | 'created' | 'updated' | 'closed' | 'reopened'> {
  if (!localePattern.test(report.locale)) throw new Error('Invalid issue locale');
  const label = labelFor(report.locale);
  const marker = markerFor(report.locale);
  const candidates = (await tracker.list()).filter(issue => !issue.pullRequest
    && (issue.labels.includes(label) || issue.body?.split('\n', 1)[0]?.trimEnd() === marker));
  if (candidates.length > 1) throw new Error('Multiple tracking issue candidates for ' + report.locale);
  const issue = candidates[0];
  const rendered = renderIssue(report);
  if (!issue) {
    if (!report.findings.length) return 'unchanged';
    if (!await tracker.reserve(label)) {
      throw new Error('Issue creation is already reserved for ' + report.locale + '; inspect the tracker before recovery');
    }
    await tracker.create({ title: rendered.title, body: rendered.body, labels: [label] });
    return 'created';
  }

  if (!issue.labels.includes(label) || issue.body?.split('\n', 1)[0]?.trimEnd() !== marker) {
    throw new Error('Tracking issue identity is inconsistent for ' + report.locale);
  }
  const stored = /^<!-- findings:([a-f0-9]{64}) -->\r?$/m.exec(issue.body)?.[1];
  if (!stored) throw new Error('Tracking issue is missing its findings marker for ' + report.locale);
  const findingsChanged = stored !== rendered.digest;
  const layoutChanged = !issue.body.split(/\r?\n/).includes(rendered.layoutMarker);
  if (!findingsChanged && !layoutChanged) return 'unchanged';

  const desired = report.findings.length ? 'open' : 'closed';
  const stateChanged = findingsChanged && issue.state !== desired;
  await tracker.update(issue.number, {
    body: rendered.body,
    ...(stateChanged ? { state: desired, state_reason: desired === 'closed' ? 'completed' : 'reopened' } : {}),
  });
  return stateChanged ? desired === 'closed' ? 'closed' : 'reopened' : 'updated';
}
