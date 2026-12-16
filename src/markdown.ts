import MarkdownIt from 'markdown-it';
import { lines } from './model.js';
import type { Entry } from './model.js';

const markdown = new MarkdownIt({ html: true });
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

export function readMarkdown(path: string, raw: string) {
  const content = lines(raw.replace(/^\uFEFF/, ''));
  const sections = new Map<string, Entry>();
  const structure = new Map<string, number>();
  let offset = 0;
  const count = (key: string) => structure.set(key, (structure.get(key) ?? 0) + 1);
  if (content[0]?.trim() === '---') {
    const end = content.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
    // An initial thematic break is valid Markdown. Treat only field-shaped headers as metadata.
    if (end > 0 && /^[\w-]+:\s+/.test(content[1] ?? '')) {
      const fields = content.slice(1, end);
      for (const field of fields) {
        const name = /^([\w-]+):/.exec(field)?.[1];
        if (name) count('front matter field ' + name);
      }
      sections.set('Front matter', { path, line: 1, value: fields.join('\n') });
      offset = end + 1;
    }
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
