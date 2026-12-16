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

export type Report = { upstream: string; base: string; head: string; locale: string; findings: Finding[]; newArticles: { surface: string; path: string }[] };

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

const layoutVersion = 2;
const formatNumber = new Intl.NumberFormat('en-US');

function bySurface(findings: readonly Finding[]) {
  const groups = new Map<string, Finding[]>();
  for (const item of findings) {
    const group = groups.get(item.surface);
    if (group) group.push(item);
    else groups.set(item.surface, [item]);
  }
  return [...groups].sort(([a], [b]) => lexical(a, b)).map(([surface, items]) => {
    const resources = new Map<string, number>();
    for (const item of items) {
      const resource = item.sourceDocument ? [item.sourceDocument] : [item.source.path, item.subject];
      resources.set(JSON.stringify(resource), item.sourceWords ?? 0);
    }
    return {
      surface, items,
      confirmed: items.filter(item => item.certainty === 'confirmed').length,
      words: [...resources.values()].reduce((total, count) => total + count, 0),
    };
  });
}

export function renderIssue(report: Report): { title: string; body: string; digest: string; layoutMarker: string } {
  const signature = digest(report.findings.map(item => item.fingerprint).sort(lexical));
  const groups = bySurface(report.findings);
  const layoutMarker = '<!-- layout:v' + layoutVersion + ':' + digest(groups.map(({ surface, words }) => [surface, words])) + ' -->';
  const base = 'https://github.com/' + report.upstream;
  const blob = (site: Site, commit: string) => base + '/blob/' + commit + '/'
    + site.path.split('/').map(segment => encodeURIComponent(segment).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
    + (/\.mdx?$/i.test(site.path) ? '?plain=1' : '') + '#L' + site.line;
  const title = 'Translation maintenance · ' + report.locale;
  let body = [
    markerFor(report.locale), '<!-- findings:' + signature + ' -->', layoutMarker, '',
    'Upstream [snapshot](' + base + '/commit/' + report.head + ') · [review baseline](' + base + '/commit/' + report.base
      + ') · [source diff](' + base + '/compare/' + report.base + '...' + report.head + ')',
    '',
  ].join('\n');
  if (!groups.length) {
    return { title, body: body + '\nAll tracked findings are resolved.\n', digest: signature, layoutMarker };
  }

  body += '\n## Summary\n\n| Surface | Confirmed | Review | Source words |\n| --- | ---: | ---: | ---: |\n';
  let summaryBytes = 0;
  let summarized = 0;
  for (const { surface, confirmed, items, words } of groups) {
    const row = '| ' + inlineCode(surface) + ' | ' + formatNumber.format(confirmed) + ' | '
      + formatNumber.format(items.length - confirmed) + ' | ' + formatNumber.format(words) + ' |\n';
    summaryBytes += Buffer.byteLength(row);
    if (summaryBytes > 8_000) break;
    body += row;
    summarized++;
  }
  const confirmed = groups.reduce((total, group) => total + group.confirmed, 0);
  const totalWords = groups.reduce((total, group) => total + group.words, 0);
  body += '| **Total** | **' + formatNumber.format(confirmed) + '** | **'
    + formatNumber.format(report.findings.length - confirmed) + '** | **' + formatNumber.format(totalWords) + '** |\n';
  if (summarized < groups.length) {
    body += '\nThe total includes ' + (groups.length - summarized) + ' surface(s) omitted from this table.\n';
  }
  body += '\nWord counts cover each affected English document or string once per surface. Markdown counts exclude frontmatter and code.\n';
  if (confirmed < report.findings.length) {
    body += '\nFor review items, check the translation and add the fingerprint to the locale’s acknowledgment list.\n';
  }

  let shown = 0;
  let bytes = Buffer.byteLength(body);
  surfaces: for (const { surface, items } of groups) {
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
