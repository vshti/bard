/**
 * `node sync.mjs normal|demo`: what `cap sync` does for a project without Capacitor
 * plugins, which is to copy the built screens and the settings into that flavour of
 * the app. The Capacitor 9 command itself needs
 * Node 24, and Bard is built with Node 22. With a first plugin from a package,
 * use `cap sync` instead: it also adds the plugin's Android code.
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import config from '../capacitor.config.ts';

const project = new URL('../', import.meta.url);
const path = (relative) => fileURLToPath(new URL(relative, project));

const flavour = process.argv[2];
if (flavour !== 'normal' && flavour !== 'demo') throw new Error('sync.mjs: say normal or demo');
const demo = flavour === 'demo';
// The demo screens, on https://localhost, ask the fake Drive over plain HTTP.
const settings = demo ? { ...config, android: { ...config.android, allowMixedContent: true } } : config;

// `main` goes into both apps, so nothing copied may be left there.
rmSync(path('app/src/main/assets/'), { recursive: true, force: true });
const assets = `app/src/${flavour}/assets/`;
rmSync(path(assets), { recursive: true, force: true });
mkdirSync(path(assets), { recursive: true });
cpSync(path(demo ? 'dist-demo' : config.webDir), path(`${assets}public`), { recursive: true });
writeFileSync(path(`${assets}capacitor.config.json`), JSON.stringify(settings, null, 2));
writeFileSync(path(`${assets}capacitor.plugins.json`), '[]');
console.log(`Copied the screens to ${assets}`);
