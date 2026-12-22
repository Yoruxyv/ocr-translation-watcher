# ocr-translation-watcher

Deterministic translation maintenance for [alibaba/open-code-review](https://github.com/alibaba/open-code-review). Scan a public upstream Git branch, compare it with a reviewed baseline, and optionally keep one persistent GitHub issue per target language in a separate tracker repository.

The default configuration tracks Indonesian website UI, documentation, README, and CONTRIBUTING. Blog and IDE monitoring are opt-in for Indonesian. See the [upstream coverage audit](docs/upstream-coverage.md) for paths and locales.

## Example tracking issue

> ## 🇮🇩 Indonesian translation status
>
> ✅ **No new keys or documents to translate.**
>
> ### Translation overview
>
> | Category | Coverage | Review items |
> | --- | --- | ---: |
> | Website UI | ✅ No missing keys | 0 |
> | Documentation | ✅ 21/21 articles present | 21 |
> | README | ✅ Translation available | 1 |
> | CONTRIBUTING | ✅ Translation available | 0 |
> | Blog | ⏭️ Excluded | — |
>
> ### ⚠️ Updates requiring review (22)
>
> Check the existing translations against the English source. One document can have several review items.

This example reflects [the upstream snapshot](https://github.com/alibaba/open-code-review/commit/d4b858c78fa412b1937cb9d7d9de687cf62352b3). Coverage tells you whether localized files and keys exist. A review item asks you to check a change or a possible Markdown mismatch. Open **View affected items and suggested actions** in the issue for source links, target paths, excerpts and review fingerprints.

When translations are missing, the headline counts only the missing keys and documents and their source words. Markdown word counts skip frontmatter and fenced code. A separate warning flags fixes such as incorrect placeholders or missing article registrations. To monitor the blog, add `website-blog` to the locale’s `surfaces` list.

## Quick start

Install Node.js 24 or newer and Git. Clone the project and run the Indonesian preview with the default configuration.

```sh
git clone https://github.com/Yoruxyv/ocr-translation-watcher.git
cd ocr-translation-watcher
npm ci --ignore-scripts
npm run scan -- --dry-run
```

The CLI defaults to dry-run. It reads upstream over HTTPS and prints the issue preview without calling GitHub's issue API. For JSON on standard output, run `npm run --silent scan -- --json`. Use `--report-dir reports` to save one JSON file per locale. The JSON includes all findings and new source articles, including articles with a localized copy.

Use a local Git checkout or mirror with enough history to connect the configured baseline to the selected ref. The offline scanner reads committed files from the object database.

```sh
npm run --silent scan -- --local-upstream /path/to/open-code-review --local-ref refs/remotes/origin/main --json
```

## Configuration

Edit [watcher.config.json](watcher.config.json), or pass `--config FILE`. Use a unique lowercase locale ID per issue. Keep that ID stable so the watcher can find the same issue across configuration changes.

| Setting | Purpose |
| --- | --- |
| `upstream.repo`, `upstream.branch` | Public GitHub repository and watched branch. |
| `baseline` | Full commit SHA serving as the reviewed source snapshot. |
| `tracker` | Optional GitHub repository pin. Hosted runs default to the repository running the workflow. |
| `locales[].id`, `regional` | Canonical issue ID and optional regional filename or runtime override, such as `pt` and `pt-BR`. |
| `locales[].surfaces` | Enabled OCR surface names or custom source/target mappings. |
| `locales[].exclude` | Optional Node glob patterns against source or target repository paths, using forward slashes. |
| `locales[].acknowledged` | Optional fingerprints of review findings a maintainer has verified. |
| Workflow `schedule` | UTC cron in [watch.yml](.github/workflows/watch.yml). Defaults to daily at 03:23 UTC. |

[Coverage configuration](examples/coverage.config.json) exercises all adapters across the audited locales. [Custom configuration](examples/custom.config.json) shows GitHub repository, path, and format overrides for another project. Custom dictionaries accept flat JSON, Java properties, or statically declared TypeScript and Kotlin maps. For TypeScript, use a variable name or `variable/locale-key` selector. Kotlin maps use the declared variable name. Custom Markdown supports individual files or mirrored directory trees.

### Baseline and findings

Keep the baseline SHA in versioned configuration. This makes reruns reproducible and avoids transactional state spread across runners, local files, and issue writes. Start with a known source revision whose translations you have reviewed. The example configurations use the upstream audit commit. Move the baseline explicitly after reviewing the accumulated source changes and comparing the old and new reports. The watcher never automatically advances this SHA or infers that an edited translation is up to date. It verifies that the baseline is the watched commit or an ancestor. Remote scans fetch the watched branch with its history in one Git operation and verify ancestry locally. Temporary network failures can trigger up to two retries of that read-only fetch. A failed fetch or ancestry check leaves tracking issues untouched.

- **Confirmed** findings cover absent or empty translations, obsolete keys or paths, mismatching placeholder signatures, and inactive article registrations. They clear when their observable cause is fixed. An acknowledgment only applies to review findings.
- **Review** findings cover changed source strings, added or removed Markdown sections, and possible Markdown structure drift. Review the linked source or diff and the localized counterpart. To clear an accepted finding, copy its fingerprint into the locale's `acknowledged` list. A different before/after source change creates a new fingerprint. A source reversion also clears the associated change finding.
- **New articles** are listed in the JSON since the baseline. An issue receives a new-article task if the corresponding localized article is missing. A complete localized copy clears that task automatically.

## Deploy on GitHub

1. Fork the watcher and edit `locales` in [watcher.config.json](watcher.config.json) on your fork's default branch. Use the [coverage configuration](examples/coverage.config.json) to find the locale ID and shipped surfaces for your language.
2. Enable **Issues** in your fork's settings and enable workflows from its **Actions** tab. The watcher uses the fork itself as its tracker. Leave `tracker` and `WATCHER_APPLY` unset for the default behavior. The watched upstream is blocked as an issue destination. [Actions on forks](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflows-in-forked-repositories)
3. Run **Translation watcher → Run workflow** on the fork's default branch, or let the daily schedule run it. Hosted runs reconcile one issue per language by default. Select the `dry_run` input to preview a manual run or set `WATCHER_APPLY=false` to keep scheduled runs in preview mode. Each run saves a `translation-report` artifact.
4. Keep the reserved `ocr-translation-watcher:<locale>` label and machine markers on each issue. Retire an obsolete locale's issue before removing the locale from configuration.

The workflow uses its built-in token with `contents: read` for checkout and `issues: write` for reconciliation and creation reservations. CI and preview use read-only repository access. [GitHub workflow permissions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions)

### Issue lifecycle and recovery

On the first actionable scan, the watcher obtains the locale's unique GitHub label before sending the single issue-create request. A concurrent run can attach findings to an existing owned issue or lose the reservation. It cannot send a second creation request. A repository-wide Actions concurrency group serializes scans and updates, and closed issues are included in the lookup. Once an issue uses the current layout, unchanged findings and coverage summaries cause zero writes, including after a manual state change. A layout upgrade or a change in the displayed coverage or missing word count refreshes the issue body and preserves its state when the findings match. A changed finding set replaces the generated tables. A clean scan closes the issue, and later drift reopens it. The watcher has no comment operation. [GitHub workflow concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) · [GitHub issue and label endpoints](https://docs.github.com/en/rest/issues/labels#create-a-label)

The creation reservation stays in place after a timeout or cancellation. If the subsequent run finds the issue, it resumes normally. If the label exists and the issue cannot be found, the reservation blocks any second creation attempt. Pause apply mode, confirm all runs have stopped, and inspect open and closed issues. Restore missing ownership metadata on an existing issue. Delete the reserved label only after establishing that no create request produced an issue. Multiple identity matches require manual reconciliation. A reservation failure is reported for that locale and the workflow can still reconcile the other locales from the completed scan.

## Architecture

| Module | Responsibility |
| --- | --- |
| `src/git.ts` | Fetch both immutable snapshots into a temporary bare repository and load selected UTF-8 blobs. Upstream code is never checked out or executed. |
| `src/ocr.ts`, `src/registry.ts` | Map OCR paths and validate its website article maps, directory entries, and loaders. |
| `src/parsers.ts`, `src/markdown.ts`, `src/detect.ts` | Parse localization resources, compare entries and sections, and compute stable finding fingerprints. |
| `src/config.ts`, `src/scan.ts`, `src/cli.ts` | Validate configuration, finish the full scan before any GitHub mutations, and expose reports and apply mode. |
| `src/issues.ts` | Render coverage, review counts, and collapsible finding tables with commit links and excerpts, handle persistent issue identity, and reconcile on material changes. |

A fetch, incomplete snapshot, unsupported source syntax, or failed required-file read aborts the scan before issue reconciliation. Scans are stateless apart from the checked-in baseline and acknowledgment configuration. GitHub itself holds issue identity and the initial creation reservation.

## Limits

- Semantic translation quality requires human review. The baseline does not establish that pre-existing translations were current. Placeholder checks cover common named, numbered, and printf-style forms. Complex interpolation grammars may require additional checks.
- Markdown section comparison uses English heading hierarchy and occurrence. A renamed heading appears as a removal and an addition. Outline, table, code-fence, and front matter checks can flag intentional localized differences and are review items. The standalone Korean Codex guide is monitored against a related source section only.
- The CLI targets public GitHub repositories with SHA-1 Git commits. The configured baseline must remain fetchable and contain each enabled source surface. If upstream changes a resource schema or moves a required source file, update the adapter or config after inspecting the failure.
- GitHub caps issue bodies. An oversized checklist is summarized with an omitted count. The workflow artifact retains every finding and its full before/after text for 30 days. A local JSON scan can regenerate the report.
- The one-issue invariant assumes the reserved label and issue metadata are retained and this workflow is the only automated writer. GitHub API behavior is tested with mocks. Live writes require deployment and explicit opt-in.

See [CONTRIBUTING.md](CONTRIBUTING.md) for bug reports, language coverage, and pull requests. The project is [MIT licensed](LICENSE).
