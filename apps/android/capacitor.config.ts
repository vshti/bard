import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.vshti.bard',
  appName: 'Bard',
  webDir: 'dist',
  // Capacitor otherwise logs every call between the screens and native code, tokens included.
  loggingBehavior: 'none',
  // Light status icons: Bard is always dark. Its page lies under the bars from the start (`viewport-fit` in vite.config.ts).
  plugins: { SystemBars: { style: 'DARK', initialViewportFitValueHint: 'cover' } },
  android: { path: '.' },
};

export default config;
