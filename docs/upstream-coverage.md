# Upstream localization audit

Upstream `main` was resolved directly from GitHub to `9cb5ae13aa2a842e0f03e5638e5ac2f00df56931` on 2026-12-16. The audit inspected its tracked tree, resource declarations, documentation loaders, and translation-sync workflow. The [coverage configuration](../examples/coverage.config.json) was then dry-run against the same public branch with the audited commit as its baseline. [Upstream commit](https://github.com/alibaba/open-code-review/commit/9cb5ae13aa2a842e0f03e5638e5ac2f00df56931)

| Watcher surface | Upstream source and target layout | Shipped target locales | Indonesian default |
| --- | --- | --- | --- |
| `website-ui` | `pages/src/i18n/en.ts` → `<locale>.ts`. Literal dotted-key dictionaries. | `zh ja ko ru tr vi id pt` | Enabled, shipped |
| `website-docs` | `pages/src/content/docs/en/**/*.md` → `<locale>/**/*.md`, plus language bundles and `index.ts` availability and loaders. | `zh ja ko ru tr pt` have 21 articles each. `vi id` have empty bundles with English fallback. | Enabled, 21 gaps |
| `website-blog` | `pages/src/content/blog/en/*.md` → `<locale>/*.md`, including front matter and the maps in `index.ts`. | `zh ja` have both articles. Other locales fall back to English. | Disabled, opt-in |
| `readme` | `README.md` → `docs/i18n/README.<region>.md`. | `zh-CN ja-JP ko-KR ru-RU tr-TR vi-VN id-ID pt-BR fr-FR` | Enabled, shipped |
| `contributing` | `CONTRIBUTING.md` → `docs/i18n/CONTRIBUTING.<region>.md`. | `zh-CN ja-JP ko-KR ru-RU tr-TR vi-VN id-ID pt-BR` | Enabled, shipped |
| `shared-ide` | `extensions/frontend/src/shared/i18n.ts`, locale objects under `messages`. Shared webview UI and VS Code runtime strings. | `zh-cn ja-jp ko-kr ru-ru tr-tr pt-br` | Disabled |
| `vscode-nls` | `extensions/vscode/package.nls.json` → `package.nls.<locale>.json`. Manifest contribution strings. | `zh-cn ja ko ru tr pt-br` | Disabled |
| `vscode-readme` | `extensions/vscode/README.md` → `README.<region>.md`. | `zh-CN ja-JP ko-KR ru-RU pt-BR` | Disabled |
| `idea-host` | `extensions/idea/src/main/kotlin/com/alibaba/opencodereview/idea/model/HostStrings.kt`, `EN` → `ZH_CN` literal Kotlin maps. Swing/JCEF host UI. | `zh-CN` | Disabled |
| `idea-bundle` | `extensions/idea/src/main/resources/messages/OcrBundle.properties` → `OcrBundle_<region>.properties`. JetBrains manifest UI. | `zh_CN` | Disabled |
| `idea-readme` | `extensions/idea/README.md` → `README.<region>.md`. | `zh-CN` | Disabled |
| `codex-guide` | `plugins/open-code-review/README.md` Codex section → `plugins/open-code-review/CODEX.ko-KR.md`. Advisory source mapping for a standalone guide. | `ko-KR` | Disabled |

The counts above describe the audited commit. Indonesian documentation was subsequently added in [batch 1](https://github.com/alibaba/open-code-review/pull/2314), [batch 2](https://github.com/alibaba/open-code-review/pull/2315) and [batch 3](https://github.com/alibaba/open-code-review/pull/2323). Both configurations now exclude the blog for Indonesian and keep it enabled for Chinese and Japanese.

The existing upstream translation-sync workflow checks README outlines and warns on selected documentation file changes during pull requests. The watcher can run independently of those pull requests. The audit found no separate translated CLI, ACP, built-in rule documentation, or agent skill bundles in the tree. Those English-authored resources and unpaired source text are outside translation parity checking. [Upstream translation-sync workflow](https://github.com/alibaba/open-code-review/blob/9cb5ae13aa2a842e0f03e5638e5ac2f00df56931/.github/workflows/translation-sync.yml)

## Reproduce

```sh
npm ci --ignore-scripts
npm test
npm run scan -- --config examples/coverage.config.json --dry-run --report-dir reports
```

At the audited commit, the original dry run returned 23 confirmed findings for Indonesian, including two blog posts. The current configuration tracks the 21 documentation gaps at that revision. Other enabled locale and surface combinations returned zero confirmed findings and 11 structural review items across Chinese, Japanese, Korean, Russian, and Turkish. Because HEAD and baseline were identical, this run measured present coverage and structure. The fixture suite uses distinct commits to exercise source-string and section drift.

## Acceptance fixtures

| Scenario | Reproducible check |
| --- | --- |
| New key, changed string, removed key, placeholder mismatch | `test/detect.test.ts` compares baseline and current JSON dictionaries and exercises all parser formats. |
| New article, changed section, missing document, structure, article registration | `test/detect.test.ts` exercises mirrored Markdown trees, blog activation, docs registration, and the standalone guide. |
| All discovered surfaces | `examples/coverage.config.json` exercises the 12 adapters against public upstream. |
| Identical scan produces no mutation | `test/issues.test.ts` changes the commit, line, and ordering without changing the set of finding fingerprints. |
| Updates, removal, closure, reopen | The issue fixture checks each transition and keeps issue number 17. |
| Concurrent or ambiguous creation | Twelve contenders share one reservation. Separate tests simulate a lost create response and an interruption before create. |
| Failed upstream cannot resolve an issue | Issue fixtures inject a network failure and incomplete snapshots. The Git fixture also checks missing refs against a real temporary repository. |
