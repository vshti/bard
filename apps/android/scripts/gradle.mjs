/** Runs the Gradle wrapper with Android Studio's Java and SDK, when the PC has not set its own. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function folder(name, usual) {
  const found = process.env[name] || usual;
  if (found && existsSync(found)) return found;
  console.error(`${name}: ${found ? `there is no folder ${found}` : 'not set'}. Install Android Studio, or set ${name}.`);
  process.exit(1);
}

const { LOCALAPPDATA, ProgramFiles } = process.env;
const JAVA_HOME = folder('JAVA_HOME', ProgramFiles && join(ProgramFiles, 'Android', 'Android Studio', 'jbr'));
const ANDROID_HOME = folder('ANDROID_HOME', LOCALAPPDATA && join(LOCALAPPDATA, 'Android', 'Sdk'));

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const { status, error } = spawnSync(
  join(JAVA_HOME, 'bin', 'java'),
  ['-classpath', join(project, 'gradle', 'wrapper', 'gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain', ...process.argv.slice(2)],
  { cwd: project, stdio: 'inherit', env: { ...process.env, JAVA_HOME, ANDROID_HOME } },
);
if (error) console.error(error.message);
process.exit(status ?? 1);
