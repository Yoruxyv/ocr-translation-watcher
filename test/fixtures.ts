import { parseConfig } from '../src/config.js';
import type { Snapshot } from '../src/model.js';

export const sha = (digit: string): string => digit.repeat(40);
export const snapshot = (digit: string, files: Record<string, string>): Snapshot =>
  ({ commit: sha(digit), files: new Map(Object.entries(files)) });

export const sourceJson = 'locale/en.json';
export const targetJson = 'locale/id.json';
export const configFor = (baseline = sha('1')) => parseConfig({
  version: 1, tracker: 'maintainer/tracker', upstream: { repo: 'alibaba/open-code-review', branch: 'main' }, baseline,
  locales: [{ id: 'id', surfaces: [
    { name: 'strings', kind: 'dictionary', format: 'json', source: sourceJson, target: targetJson },
    { name: 'articles', kind: 'documents', tree: true, source: 'docs/en', target: 'docs/id' },
  ] }],
});

const baseFiles = {
  [sourceJson]: '{"same":"Example","changed":"Before {name}","retired":"Retired"}',
  [targetJson]: '{"same":"Contoh","changed":"Sebelumnya {name}","retired":"Pensiun"}',
  'docs/en/start.md': '# Start\n\n## Install\n\nOld instructions.\n\n## Keep\n\nKeep this.\n',
  'docs/id/start.md': '# Mulai\n\n## Pasang\n\nCara lama.\n\n## Tetap\n\nTetap.\n',
};
export const currentFiles = {
  ...baseFiles,
  [sourceJson]: '{"same":"Example","changed":"After {name}","added":"New key"}',
  [targetJson]: '{"same":"Contoh","changed":"Sesudah {nama}","retired":"Pensiun"}',
  'docs/en/start.md': '# Start\n\n## Install\n\nNew instructions.\n\n## Keep\n\nKeep this.\n',
  'docs/en/new.md': '# New page\n\nNew content.',
};
export const baseline = snapshot('1', baseFiles);
export const current = snapshot('2', currentFiles);
