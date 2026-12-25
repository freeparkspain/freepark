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
  'build routes and guide you to your destination. It is not used in the background.';

// The same sentence in the app's other languages (iOS permission dialog).
// Only native builds contain it — Expo Go shows its own text.
const LOCATION_WHEN_IN_USE_LOCALIZED = {
  ru: 'FreePark использует ваше местоположение, пока приложение открыто: показывает парковки рядом, '
    + 'строит маршрут и ведёт вас к цели. В фоне оно не используется.',
  es: 'FreePark usa tu ubicación mientras la app está abierta para mostrarte aparcamientos cercanos, '
    + 'calcular rutas y guiarte hasta tu destino. No se usa en segundo plano.',
  de: 'FreePark nutzt Ihren Standort, solange die App geöffnet ist, um Parkplätze in Ihrer Nähe zu zeigen, '
    + 'Routen zu berechnen und Sie ans Ziel zu führen. Im Hintergrund wird er nicht verwendet.',
  fr: 'FreePark utilise votre position lorsque l’application est ouverte pour afficher les parkings proches, '
    + 'calculer des itinéraires et vous guider. Elle n’est pas utilisée en arrière-plan.',
};
const locales = Object.fromEntries(Object.entries(LOCATION_WHEN_IN_USE_LOCALIZED).map(
  ([language, text]) => [language, { ios: { NSLocationWhenInUseUsageDescription: text } }],
));

module.exports = () => ({
  name: 'FreePark',
  slug: 'freepark',
  version: '1.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  locales,
  splash: {
    resizeMode: 'contain',
    backgroundColor: '#3B82F6',
  },
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'com.freepark.app',
    // Let iOS show its own dialogs in the phone's language too.
    infoPlist: { CFBundleAllowMixedLocalizations: true },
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
