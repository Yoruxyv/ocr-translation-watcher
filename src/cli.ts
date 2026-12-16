import { parseArgs } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readConfig } from './config.js';
import { GitHubTracker, reconcile, renderIssue } from './issues.js';
import { scan } from './scan.js';

function printError(error: unknown, locale?: string): void {
  const message = error instanceof Error ? error.message : 'Translation scan failed';
  console.error((locale ? locale + ': ' : '') + message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' '));
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      config: { type: 'string', default: 'watcher.config.json' },
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      json: { type: 'boolean' },
      'report-dir': { type: 'string' },
      'local-upstream': { type: 'string' },
      'local-ref': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('Usage: npm run scan -- [--config FILE] [--dry-run] [--json] [--report-dir DIR]\n'
      + '       [--local-upstream GIT_DIRECTORY [--local-ref FULL_REF]]\n'
      + '       [--apply (authorized GitHub Actions workflow only)]');
    return;
  }
  if (values.apply && (values['dry-run'] || values['local-upstream'] || values['local-ref'])) {
    throw new Error('Apply cannot be combined with a dry run or a local snapshot');
  }
  if (values['local-ref'] && !values['local-upstream']) throw new Error('--local-ref requires --local-upstream');
  const config = await readConfig(values.config);
  let tracker: GitHubTracker | undefined;
  if (values.apply) {
    const repository = process.env.GITHUB_REPOSITORY?.toLowerCase();
    const event = process.env.GITHUB_EVENT_NAME;
    const workflow = process.env.GITHUB_WORKFLOW_REF ?? '';
    if (!config.tracker || repository !== config.tracker || process.env.GITHUB_ACTIONS !== 'true'
      || !['schedule', 'workflow_dispatch'].includes(event ?? '')
      || !workflow.toLowerCase().startsWith(config.tracker + '/.github/workflows/watch.yml@refs/heads/')) {
      throw new Error('Apply requires the configured tracker repository and its scheduled watcher workflow');
    }
    tracker = new GitHubTracker(config.tracker, config.upstream.repo, process.env.GH_TOKEN ?? '');
  }
  const reports = await scan(config, values['local-upstream']
    ? { path: values['local-upstream'], ref: values['local-ref'] }
    : undefined);
  if (values['report-dir']) {
    await mkdir(values['report-dir'], { recursive: true });
    for (const report of reports) {
      await writeFile(join(values['report-dir'], report.locale + '.json'), JSON.stringify(report, null, 2) + '\n');
    }
  }
  if (values.json) console.log(JSON.stringify(reports, null, 2));
  if (tracker) {
    for (const report of reports) {
      try {
        console.error(report.locale + ': ' + await reconcile(tracker, report));
      } catch (error) {
        printError(error, report.locale);
      }
    }
  } else if (!values.json) {
    for (const report of reports) {
      const { title, body } = renderIssue(report);
      console.log('# ' + title + '\n\n' + body);
    }
  }
}

main().catch(printError);
