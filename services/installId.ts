import AsyncStorage from '@react-native-async-storage/async-storage';

// ─── Anonymous install id ─────────────────────────────────────────────────────
// A random id generated on first use, used ONLY to de-duplicate and rate-limit
// parking reports. The server stores an HMAC of it, never the raw value. No
// account, device identifier or location is involved.

const KEY = 'freepark-install-id-v1';
let cached: string | null = null;

function randomId(): string {
  const chunk = () => Math.floor(Math.random() * 0x1_0000_0000).toString(36).padStart(7, '0');
  return `${Date.now().toString(36)}-${chunk()}-${chunk()}-${chunk()}`;
}

export async function getInstallId(): Promise<string> {
  if (cached) return cached;
  try {
    const stored = await AsyncStorage.getItem(KEY);
    if (stored && /^[A-Za-z0-9-]{16,128}$/.test(stored)) {
      cached = stored;
      return stored;
    }
  } catch {
    /* storage unavailable — fall through to an in-memory id */
  }
  const id = randomId();
  cached = id;
  AsyncStorage.setItem(KEY, id).catch(() => undefined);
  return id;
}
