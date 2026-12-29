import type { Coverage } from './detect.js';
import type { Surface } from './model.js';

export const ocrSurfaces = [
  'website-ui', 'website-docs', 'website-blog', 'readme', 'contributing', 'shared-ide',
  'vscode-nls', 'vscode-readme', 'idea-host', 'idea-bundle', 'idea-readme', 'codex-guide',
] as const;

const surfaceLabels: Readonly<Record<string, string>> = {
  'website-ui': 'Website UI', 'website-docs': 'Documentation', 'website-blog': 'Blog',
  readme: 'README', contributing: 'CONTRIBUTING',
};

export function describeCoverage(coverage: Coverage[], surfaces: Surface[]) {
  if (surfaces.some(s => s.kind === 'documents' && s.spec.registry && s.spec.surface === 'website-docs')
    && !coverage.some(item => item.surface === 'website-blog')) {
    coverage.push({ surface: 'website-blog', kind: 'excluded' });
  }
  for (const item of coverage) {
    if (Object.hasOwn(surfaceLabels, item.surface)) item.label = surfaceLabels[item.surface];
  }
}

const variants: Record<string, string> = {
  zh: 'zh-CN', ja: 'ja-JP', ko: 'ko-KR', ru: 'ru-RU', tr: 'tr-TR',
  pt: 'pt-BR', vi: 'vi-VN', id: 'id-ID', fr: 'fr-FR',
};

export function ocrSurface(surface: string, locale: string, regional = variants[locale] ?? locale): Surface {
  const shared = 'extensions/frontend/src/shared/i18n.ts';
  const host = 'extensions/idea/src/main/kotlin/com/alibaba/opencodereview/idea/model/HostStrings.kt';
  const bundle = 'extensions/idea/src/main/resources/messages/OcrBundle';
  const website = 'pages/src/content/';
  const docs = website + 'docs/';
  const blog = website + 'blog/';
  const directory = (path: string) => ({ surface, source: path + 'en/', target: path + locale + '/', tree: true });
  const localizedReadme = (path: string) => ({
    surface, source: path + 'README.md', target: path + 'README.' + regional + '.md',
  });
  switch (surface) {
    case 'website-ui':
      return { kind: 'dictionary', spec: {
        surface, source: 'pages/src/i18n/en.ts', target: 'pages/src/i18n/' + locale + '.ts',
        format: 'ts', sourceSelector: 'en', targetSelector: locale,
      } };
    case 'website-docs':
      return { kind: 'documents', spec: {
        ...directory(docs), registry: {
          source: docs + 'en.ts', target: docs + locale + '.ts', sourceSelector: 'enDocs',
          targetSelector: locale + 'Docs', directory: docs + 'index.ts', navigation: docs + 'navigation.ts', locale,
        },
      } };
    case 'website-blog':
      return { kind: 'documents', spec: {
        ...directory(blog), registry: {
          source: blog + 'index.ts', target: blog + 'index.ts', sourceSelector: 'enPosts',
          targetSelector: locale + 'Posts', directory: blog + 'index.ts', locale,
        },
      } };
    case 'readme':
    case 'contributing': {
      const name = surface.toUpperCase();
      return { kind: 'documents', spec: {
        surface, source: name + '.md', target: 'docs/i18n/' + name + '.' + regional + '.md',
      } };
    }
    case 'shared-ide':
      return { kind: 'dictionary', spec: {
        surface, source: shared, target: shared, format: 'ts', sourceSelector: 'messages/en',
        targetSelector: 'messages/' + regional.toLowerCase(),
      } };
    case 'vscode-nls': {
      const path = 'extensions/vscode/package.nls';
      const nls = ['zh-cn', 'pt-br'].includes(regional.toLowerCase()) ? regional.toLowerCase() : locale;
      return { kind: 'dictionary', spec: {
        surface, source: path + '.json', target: path + '.' + nls + '.json', format: 'json',
      } };
    }
    case 'idea-host':
      return { kind: 'dictionary', spec: {
        surface, source: host, target: host, format: 'kotlin', sourceSelector: 'EN',
        targetSelector: regional.toUpperCase().replaceAll('-', '_'),
      } };
    case 'idea-bundle':
      return { kind: 'dictionary', spec: {
        surface, source: bundle + '.properties', target: bundle + '_' + regional.replaceAll('-', '_') + '.properties',
        format: 'properties',
      } };
    case 'vscode-readme':
    case 'idea-readme':
      return { kind: 'documents', spec: localizedReadme('extensions/' + surface.split('-')[0] + '/') };
    case 'codex-guide':
      return { kind: 'documents', spec: {
        surface, source: 'plugins/open-code-review/README.md',
        target: 'plugins/open-code-review/CODEX.' + regional + '.md', relatedHeading: 'Codex',
      } };
    default: throw new Error('Unknown OCR surface: ' + surface);
  }
}
