# Contributing

## Report a bug

Open an issue in the watcher's repository. Include the locale, affected surface and paths, the upstream and baseline SHAs, expected and actual results, and a minimal fixture or relevant dry-run output. Remove tokens and private information. Report problems with OCR itself to [alibaba/open-code-review](https://github.com/alibaba/open-code-review).

## Add language coverage

1. Check the [coverage matrix](docs/upstream-coverage.md) and verify the files and registrations that upstream ships for your language. Use the locale key from OCR, such as `ja`, and a regional override only if the filenames need one.
2. Add or update the locale in [the coverage example](examples/coverage.config.json). Enable the surfaces you intend to track. Include intentionally missing translations only when the locale aims to cover that surface. A resource with a different layout can use a [custom mapping](examples/custom.config.json).
3. Run the config in dry-run mode and include a short summary in your PR. Keep the existing baseline unless your PR is specifically updating it. If detection behavior changes, add a regression fixture with the expected finding.

Submit translation text and article registrations to upstream. This repository tracks coverage and contains no source translations.

## Submit a pull request

Use a focused branch such as `feat/add-ja-coverage` or `fix/placeholder-order`. Run the checks locally with Node.js 24 or later and Git.

~~~sh
npm ci --ignore-scripts
npm test
npm run scan -- --config examples/coverage.config.json --dry-run
~~~

In the PR, explain what changed and why. Include the fixture results or dry-run summary, note any intentional exclusions, and keep unrelated changes in separate PRs. The Windows and Ubuntu CI jobs check the project with read-only repository access.
