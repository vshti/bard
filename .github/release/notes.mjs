/**
 * `node notes.mjs <tag before, or nothing> <tag> <commit>`: what a release is called and what it says, as JSON with
 * `title` and `text`. Both come from the pull requests that are new in it: their titles, and the part "What's new" of
 * their texts, which is written for listeners (`.github/pull_request_template.md`).
 * From the environment: GH_TOKEN and GITHUB_REPOSITORY.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The pull requests a list of commit messages brought in, oldest first. */
export const numbersIn = (messages) => [...new Set(messages.flatMap((message) => {
  const [first] = message.split('\n');
  const found = /^Merge pull request #(\d+) /.exec(first) ?? / \(#(\d+)\)$/.exec(first);
  return found ? [Number(found[1])] : [];
}))];

/** The part "What's new", or null. A mention would tell somebody of every release. */
export function newsIn(body) {
  const text = (body ?? '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const [, part] = /^##[ \t]+What[’']s new[ \t]*\n([\s\S]*?)(?=^##?[ \t]|^---[ \t]*$|(?![\s\S]))/im.exec(text) ?? [];
  return part?.trim().replace(/@(?=\w)/g, '@\u200b') || null;
}

/** Says of itself that nobody would notice it. */
const isQuiet = ({ news }) => /^[-* ]*nothing you would notice/i.test(news ?? '');

/** `changes`: number, title and news of each pull request, oldest first. */
export function releaseOf({ changes, version, repository, before, tag }) {
  const seen = changes.filter((one) => !isQuiet(one)).reverse();
  const title = !seen.length ? 'Small fixes behind the scenes' : seen.length === 1 ? seen[0].title : `${seen[0].title}, and ${seen.length - 1} more`;
  const parts = seen.map(({ number, title: name, news }) => {
    const said = news ?? `There is more about it in #${number}.`;
    return seen.length === 1 && news ? said : `### ${name}\n\n${said}`;
  });
  if (!seen.length) parts.push('Nothing you would notice: this version only changes how Bard works inside.');
  const newest = `https://github.com/${repository}/releases/latest/download`;
  const more = [
    changes.length ? `More about it: ${changes.map(({ number }) => `#${number}`).join(', ')}` : '',
    before ? `[all changes in the code](https://github.com/${repository}/compare/${before}...${tag})` : '',
  ].filter(Boolean).join(' · ');
  return {
    title,
    text: [
      ...parts,
      '---',
      `Bard on your phone, e-reader or PC brings its new versions itself. To install it for the first time, take the newest [Bard.apk](${newest}/Bard.apk) for Android or [Bard-setup.exe](${newest}/Bard-setup.exe) for Windows.`,
      [`Version ${version}`, more].filter(Boolean).join(' · '),
    ].join('\n\n') + '\n',
  };
}

function ask(path, pick) {
  return JSON.parse(execFileSync('gh', ['api', path, '--jq', pick], { encoding: 'utf8', maxBuffer: 50_000_000 }));
}

/** Everything since `before`. Without one, only what the last commit brought. */
function changesBetween(repository, before, commit) {
  const messages = [];
  if (before) {
    for (let page = 1; ; page++) {
      const more = ask(`repos/${repository}/compare/${before}...${commit}?per_page=100&page=${page}`, '[.commits[].commit.message]');
      messages.push(...more);
      if (more.length < 100) break;
    }
  } else messages.push(ask(`repos/${repository}/commits/${commit}`, '.commit.message | [.]')[0]);
  return numbersIn(messages).map((number) => {
    const { title, body } = ask(`repos/${repository}/pulls/${number}`, '{title, body}');
    return { number, title, news: newsIn(body) };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [before, tag, commit] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY;
  console.log(JSON.stringify(releaseOf({ changes: changesBetween(repository, before, commit), version: tag.replace(/^v/, ''), repository, before, tag })));
}
