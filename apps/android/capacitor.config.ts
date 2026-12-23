import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.vshti.bard',
  appName: 'Bard',
  webDir: 'dist',
  // Capacitor otherwise logs every call between the screens and native code, tokens included.
  loggingBehavior: 'none',
  // Light status icons: Bard is always dark.
  plugins: { SystemBars: { style: 'DARK' } },
  android: { path: '.' },
};

export default config;
