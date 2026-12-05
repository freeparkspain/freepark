// Dynamic Expo config (single source of truth — no static app.json).
// Injects the native Google Maps SDK keys from the environment so iOS AND
// Android both render Google Maps (never Apple Maps). The key lives in .env as
// EXPO_PUBLIC_GOOGLE_MAPS_API_KEY and is read at config-eval time.
//
// Location: FOREGROUND ONLY. Navigation and parking suggestions run while the
// app is open; background location is deliberately not requested (see
// docs/MOBILE.md, "Background navigation"). The Android background permission
// is explicitly blocked so no dependency can add it silently.
const GOOGLE_MAPS_API_KEY = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY ?? '';

const LOCATION_WHEN_IN_USE =
  'FreePark uses your location while the app is open to show parking near you, ' +
  'build routes and suggest parking near your destination. It is not used in the background.';

module.exports = () => ({
  name: 'FreePark',
  slug: 'freepark',
  version: '1.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  splash: {
    resizeMode: 'contain',
    backgroundColor: '#3B82F6',
  },
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'com.freepark.app',
    config: {
      googleMapsApiKey: GOOGLE_MAPS_API_KEY,
    },
  },
  android: {
    adaptiveIcon: {
      backgroundColor: '#3B82F6',
    },
    package: 'com.freepark.app',
    config: {
      googleMaps: { apiKey: GOOGLE_MAPS_API_KEY },
    },
    blockedPermissions: [
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      'android.permission.FOREGROUND_SERVICE_LOCATION',
    ],
  },
  plugins: [
    // Required by SDK 58 (expo install --fix cannot edit a dynamic config).
    'expo-font',
    'expo-status-bar',
    [
      'expo-location',
      {
        locationWhenInUsePermission: LOCATION_WHEN_IN_USE,
        isIosBackgroundLocationEnabled: false,
        isAndroidBackgroundLocationEnabled: false,
        isAndroidForegroundServiceEnabled: false,
      },
    ],
  ],
  web: {
    bundler: 'metro',
    favicon: './assets/favicon.png',
  },
});
