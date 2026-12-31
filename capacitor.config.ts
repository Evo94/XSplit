import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.xsplit.app',
  appName: 'XSplit',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    captureInput: true,
    backgroundColor: '#f6f7fb',
  },
  plugins: {
    Camera: {
      photosPermission: 'Consenti a XSplit di accedere alle foto per leggere i QR code dei gruppi.',
    },
  },
};

export default config;
