import { I18nManager, Platform, Settings } from 'react-native';

/**
 * The phone's language tag ("ru-ES", "de_DE") without an extra native module:
 * iOS keeps the user's preferred languages in the app defaults, Android gives
 * the locale through I18nManager; Intl is the last resort.
 */
export function deviceLanguageTag(): string | null {
  try {
    if (Platform.OS === 'ios') {
      const preferred: unknown = Settings.get('AppleLanguages');
      if (Array.isArray(preferred) && typeof preferred[0] === 'string') return preferred[0];
    }
    const constants: { localeIdentifier?: string | null } = I18nManager.getConstants();
    if (constants.localeIdentifier) return constants.localeIdentifier;
  } catch {
    // Not available on this platform — ask Intl below.
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return null;
  }
}
