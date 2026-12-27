/**
 * `node emulator-logs.mjs <run> [folder]`: fetches what the failed checks of a run on GitHub left: pictures, films, the
 * phone's logs. The same is under Artifacts of the run, for a person with a browser. This reads the copy that the
 * workflow prints into its log, as `gh api` can reach that where the store of the artifacts is closed.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BEGIN = '-----BEGIN BARD LOGS-----';
export const END = '-----END BARD LOGS-----';

/** The archive in the log of a job; null when it has none. Each line of a log begins with its time. */
export function packedIn(log) {
  const lines = log.split(/\r?\n/).map((line) => line.replace(/^\uFEFF?\S+Z /, ''));
  const [from, to] = [lines.indexOf(BEGIN), lines.indexOf(END)];
  return from < 0 || to < from ? null : Buffer.from(lines.slice(from + 1, to).join(''), 'base64');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [run, folder = `emulator-logs-${run}`] = process.argv.slice(2);
  if (!/^\d+$/.test(run ?? '')) throw new Error('emulator-logs.mjs: say the number of the run');
  const repo = process.env.GITHUB_REPOSITORY || 'vshti/bard';
  const ask = (path) => execFileSync('gh', ['api', `repos/${repo}/actions/${path}`], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  // Also those that ended well, as a check may have passed only at its second try.
  const ended = JSON.parse(ask(`runs/${run}/jobs?per_page=100`)).jobs.filter((job) => ['failure', 'success'].includes(job.conclusion));
  for (const [i, job] of ended.entries()) {
    const packed = packedIn(ask(`jobs/${job.id}/logs`));
    if (!packed) {
      console.log(`${job.name}: ${job.conclusion}, nothing kept`);
      continue;
    }
    const to = join(folder, String(i + 1));
    mkdirSync(to, { recursive: true });
    const file = join(to, 'logs.tgz');
    writeFileSync(file, packed);
    execFileSync('tar', ['-xzf', 'logs.tgz'], { cwd: to });
    console.log(`${job.name}: ${to}`);
  }
}
