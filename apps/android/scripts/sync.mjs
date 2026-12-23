/**
 * What `cap sync` does for a project without Capacitor plugins: copy the built
 * screens and the settings into the app. The Capacitor 9 command itself needs
 * Node 24, and Bard is built with Node 22. With a first plugin from a package,
 * use `cap sync` instead: it also adds the plugin's Android code.
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import config from '../capacitor.config.ts';

const project = new URL('../', import.meta.url);
const path = (relative) => fileURLToPath(new URL(relative, project));

const assets = 'app/src/main/assets/';
rmSync(path(assets), { recursive: true, force: true });
mkdirSync(path(assets), { recursive: true });
cpSync(path(config.webDir), path(`${assets}public`), { recursive: true });
writeFileSync(path(`${assets}capacitor.config.json`), JSON.stringify(config, null, 2));
writeFileSync(path(`${assets}capacitor.plugins.json`), '[]');
console.log(`Copied the screens to ${assets}`);
