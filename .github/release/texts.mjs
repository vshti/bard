/**
 * `node texts.mjs`: gives the releases in `texts.json` the title and the text that stand there. For those that came out
 * with their version only, and to put a wrong one right. Releases that aren't there any more are left out.
 * From the environment: GH_TOKEN and GITHUB_REPOSITORY.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const texts = JSON.parse(readFileSync(new URL('texts.json', import.meta.url), 'utf8'));
const releases = `repos/${process.env.GITHUB_REPOSITORY}/releases`;
const gh = (args, input) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', input, maxBuffer: 50_000_000 });

const there = gh(['--paginate', `${releases}?per_page=100`, '--jq', '.[] | {id, tag_name, name, body} | @json']).trim().split('\n').map((line) => JSON.parse(line));
// The apps look for their new version at the latest release, and an edited one becomes that unless told otherwise.
const latest = JSON.parse(gh([`${releases}/latest`])).id;
for (const { id, tag_name: tag, name, body } of there) {
  const to = texts[tag];
  if (!to || (name === to.title && body?.trim() === to.text.trim())) continue;
  gh(['-X', 'PATCH', `${releases}/${id}`, '--input', '-', '--silent'], JSON.stringify({ name: to.title, body: to.text, make_latest: String(id === latest) }));
  console.log(`${tag}: ${to.title}`);
}
