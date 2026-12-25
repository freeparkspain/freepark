import { useEffect, useMemo, useState } from 'react';
import { useParkingStore } from '../store/useParkingStore';
import { deviceLanguageTag } from './deviceLanguage';
import { setLanguage } from './index';
import { Language, resolveLanguage } from './languages';

/** Saved settings normally arrive within a few ms; never wait longer. */
const SETTINGS_WAIT_MS = 1_500;

/** True once the saved settings are read (or could not be read in time). */
function useSettingsReady(): boolean {
  const [ready, setReady] = useState(() => useParkingStore.persist.hasHydrated());
  useEffect(() => {
    if (ready) return;
    const finish = () => setReady(true);
    const unsubscribe = useParkingStore.persist.onFinishHydration(finish);
    const timer = setTimeout(finish, SETTINGS_WAIT_MS);
    // Finished between the first render and this effect.
    if (useParkingStore.persist.hasHydrated()) finish();
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [ready]);
  return ready;
}

/**
 * The app's language from the user's setting; null while the saved setting is
 * still being read (drawing the map twice at start would be wasteful). Sets it
 * for t() BEFORE the children render, so nothing is ever drawn in the previous
 * language.
 */
export function useAppLanguage(): Language | null {
  const ready = useSettingsReady();
  const setting = useParkingStore((s) => s.language);
  return useMemo(() => {
    if (!ready) return null;
    const language = resolveLanguage(setting, deviceLanguageTag());
    setLanguage(language);
    return language;
  }, [ready, setting]);
}
