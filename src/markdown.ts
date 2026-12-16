import MarkdownIt from 'markdown-it';
import { lines } from './model.js';
import type { Entry } from './model.js';

const markdown = new MarkdownIt({ html: true });
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

const words = new Intl.Segmenter('en', { granularity: 'word' });

export function countWords(text: string): number {
  let count = 0;
  for (const segment of words.segment(text)) {
    if (segment.isWordLike) count++;
  }
  return count;
}

function frontMatterEnd(content: readonly string[]): number {
  if (content[0]?.trim() !== '---') return 0;
  const end = content.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
  if (end < 1) return 0;
  // Require a YAML field so a Markdown thematic break is not mistaken for metadata.
  const firstField = content.slice(1, end).find(line => line.trim() && !line.trimStart().startsWith('#'));
  return firstField && /^[\w-]+:(?:\s|$)/.test(firstField) ? end + 1 : 0;
}

export function countMarkdownWords(raw: string): number {
  const content = lines(raw.replace(/^\uFEFF/, ''));
  const tokens = markdown.parse(content.slice(frontMatterEnd(content)).join('\n'), {});
  const prose = tokens.filter(token => token.type === 'inline').map(token =>
    (token.children ?? []).map(child => {
      if (child.type === 'text' || child.type === 'image') return child.content;
      if (['softbreak', 'hardbreak', 'code_inline', 'html_inline'].includes(child.type)) return ' ';
      return '';
    }).join(''),
  ).join('\n');
  return countWords(prose);
}

export function readMarkdown(path: string, raw: string) {
  const content = lines(raw.replace(/^\uFEFF/, ''));
  const sections = new Map<string, Entry>();
  const structure = new Map<string, number>();
  const offset = frontMatterEnd(content);
  const count = (key: string) => structure.set(key, (structure.get(key) ?? 0) + 1);
  if (offset) {
    const fields = content.slice(1, offset - 1);
    for (const field of fields) {
      const name = /^([\w-]+):/.exec(field)?.[1];
      if (name) count('front matter field ' + name);
    }
    sections.set('Front matter', { path, line: 1, value: fields.join('\n') });
  }

  const headings: { level: number; title: string }[] = [];
  const occurrences = new Map<string, number>();
  let section = 'Introduction';
  let start = offset;
  function save(end: number): void {
    const value = content.slice(start, end).join('\n').trim();
    if (value) sections.set(section, { path, line: start + 1, value });
  }
  const tokens = markdown.parse(content.slice(offset).join('\n'), {});
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'heading_open' && token.map) {
      const row = offset + token.map[0];
      if (row >= start) {
        save(row);
        const level = Number(token.tag[1]);
        const title = normalize(tokens[index + 1]?.content ?? '');
        while (headings.length && headings.at(-1)!.level >= level) headings.pop();
        headings.push({ level, title });
        const trail = headings.map(h => h.title).join(' / ');
        const number = (occurrences.get(trail) ?? 0) + 1;
        occurrences.set(trail, number);
        section = 'Heading: ' + trail + (number === 1 ? '' : ' #' + number);
        start = row;
      }
      count('level ' + token.tag[1] + ' heading');
    }
    if (token.type === 'fence') {
      count('fenced code block');
      const fence = /^ {0,3}(?:> ?)*(?:\s*[-+*] )?(\x60{3,}|~{3,})/.exec((token.map && content[offset + token.map[0]]) ?? '')?.[1];
      if (fence && token.map) {
        const last = content[offset + token.map[1] - 1]?.trim() ?? '';
        const closing = new RegExp('(?:^|[> ]\\s*)' + fence[0] + '{' + fence.length + ',}\\s*$');
        if (token.map[1] - token.map[0] < 2 || !closing.test(last)) count('unclosed fenced code block');
      }
    }
    if (token.type === 'table_open') count('table');
  }
  save(content.length);
  return { sections, structure };
}
