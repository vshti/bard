/**
 * Plan 1.2 Task 1: demo mode never ships. The GitHub Pages build must carry
 * no FakeDrive and no demo audio.
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** The real CLI build in a child process: vitest's own environment changes Vite's module graph. */
const VITE_BIN = join(process.cwd(), 'node_modules', 'vite', 'bin', 'vite.js');

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(p)));
    else out.push(p);
  }
  return out;
}

/** Builds into a temp dir with GITHUB_PAGES=1 and hands the output files to `check`. */
async function withBuild(mode: string, check: (files: string[]) => Promise<void>): Promise<void> {
  const outDir = await mkdtemp(join(tmpdir(), 'bard-build-'));
  const prev = process.env.GITHUB_PAGES;
  process.env.GITHUB_PAGES = '1';
  try {
    await run(process.execPath, [VITE_BIN, 'build', '--mode', mode, '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: process.cwd(),
      env: { ...process.env, GITHUB_PAGES: '1', NODE_ENV: '', VITEST: '' },
    });
    await check(await filesUnder(outDir));
  } finally {
    if (prev === undefined) delete process.env.GITHUB_PAGES;
    else process.env.GITHUB_PAGES = prev;
    await rm(outDir, { recursive: true, force: true });
  }
}

const textOf = async (files: string[]): Promise<Array<[string, string]>> =>
  Promise.all(files.filter((x) => /\.(js|html|webmanifest)$/.test(x)).map(async (f) => [f, await readFile(f, 'utf8')] as [string, string]));

it('the GITHUB_PAGES build contains no FakeDrive, demo/audio, Capacitor, BardNative, hand-over or makeEpub', async () => {
  await withBuild('production', async (files) => {
    // Plan 4.2 Task 1: the policy is there once, first in the head, and the page's encoding still early enough.
    const page = await readFile(files.find((f) => /[\\/]index\.html$/.test(f))!, 'utf8');
    expect(page).toMatch(/<head>\s*<meta http-equiv="Content-Security-Policy" content="default-src/);
    expect(page.split('Content-Security-Policy')).toHaveLength(2);
    expect(page.indexOf('charset=')).toBeLessThan(1000);
    expect(page).not.toMatch(/<script(?![^>]* src=)/);
    expect(files.some((f) => /demo[\\/]audio/.test(f))).toBe(false);
    for (const [f, text] of await textOf(files)) {
      expect(text, f).not.toMatch(/FakeDrive/);
      expect(text, f).not.toMatch(/demo\/audio/);
      expect(text, f).not.toMatch(/capacitor|BardNative|bard handover|tauri/i);
      // Plan 3.1 Task 7: nothing of the demo app or the fake Drive server.
      expect(text, f).not.toMatch(/10\.0\.2\.2|:5190|__test\//);
      // Plan 4.1 Task 1: nor the test EPUBs' generator name.
      expect(text, f).not.toMatch(/bard-make-epub/);
    }
  });
}, 120_000);

it('the android-demo build sends Drive to the PC and has no service worker', async () => {
  await withBuild('android-demo', async (files) => {
    expect(files.some((f) => /[\\/]sw\.js$/.test(f))).toBe(false);
    const texts = await textOf(files);
    expect(texts.some(([, t]) => t.includes('10.0.2.2:5190'))).toBe(true);
    // The Android app has no reader yet, so its page has no policy (plan 4.5 brings both). Its chapters have theirs.
    expect(texts.some(([f, t]) => f.endsWith('.html') && t.includes('Content-Security-Policy'))).toBe(false);
  });
}, 120_000);

it('control: a demo-mode build does carry FakeDrive and makeEpub (so the check above can fail)', async () => {
  await withBuild('demo', async (files) => {
    const texts = await textOf(files);
    expect(texts.some(([, t]) => /FakeDrive/.test(t))).toBe(true);
    expect(texts.some(([, t]) => /bard-make-epub/.test(t))).toBe(true);
  });
}, 120_000);

it('the windows builds have no service worker, and only the demo has the fake Drive', async () => {
  for (const mode of ['windows', 'windows-demo']) {
    await withBuild(mode, async (files) => {
      expect(files.some((f) => /[\\/]sw\.js$/.test(f))).toBe(false);
      const texts = await textOf(files);
      expect(texts.some(([, t]) => t.includes('127.0.0.1:5190')), mode).toBe(mode === 'windows-demo');
      expect(texts.some(([f, t]) => f.endsWith('.html') && t.includes('ipc:') && t.includes('src="/assets/'))).toBe(true);
    });
  }
}, 240_000);
