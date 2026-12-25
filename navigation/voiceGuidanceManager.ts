import * as Speech from 'expo-speech';
import { VOICE_IMMEDIATE_DISTANCE_M, VOICE_LOOKAHEAD_SECONDS } from '../constants/navigation';
import { Language, getLanguage, t } from '../i18n';
import { LANGUAGE_TAGS, VOICE_TAGS } from '../i18n/languages';
import { spokenDistance } from './format';
import { AnnouncementThrottle, ThrottleOptions } from './announcementThrottle';
import { VOICE_EVENT_CONFIG } from '../constants/tripParking';

// ─── VoiceGuidanceManager ─────────────────────────────────────────────────────
// Speaks staged prompts in the app's language for the upcoming maneuver and remembers what it
// has already said so nothing repeats. Four stages per maneuver:
//   role 0 — early warning (distance scales with speed, min ~500 m)
//   role 1 — ~200 m
//   role 2 — ~50 m
//   role 3 — at the maneuver ("now")
// Only the bracket the driver is currently inside is spoken, so when maneuvers
// are close together the far stages are naturally skipped (never four in a row).
//
// TTS voice: the best one the phone has for the app's language (VOICE_TAGS),
// looked up again when the language changes. Without such a voice the phone's
// own default for that language speaks; if TTS fails, the UI text still shows.

type Stage = { role: number; text: string };

export class VoiceGuidanceManager {
  /** Session mute (the speaker button in the trip bar). */
  private muted = false;
  /** Persistent user setting: voice guidance on/off (navigation keeps working). */
  private enabled = true;
  private readonly throttle = new AnnouncementThrottle();
  private available = true;
  private language: string = LANGUAGE_TAGS.en;
  private voiceId: string | undefined;
  /** App language the voice above was chosen for. */
  private voiceFor: Language | null = null;
  /** Keys of already-spoken prompts: `${stepKey}:${role}`. */
  private readonly spoken = new Set<string>();

  constructor() {
    // Look the voice up in the background. Speaking before that is done uses
    // the plain language tag, which the phone resolves itself.
    void this.resolveVoice();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.stopSpeaking();
  }

  isMuted(): boolean {
    return this.muted;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.stopSpeaking();
  }

  private get silent(): boolean {
    return this.muted || !this.enabled || !this.available;
  }

  /** Call when a brand-new route is applied — forget prior prompts. */
  reset(): void {
    this.spoken.clear();
  }

  /** Cancel any in-progress utterance and free resources. */
  dispose(): void {
    this.stopSpeaking();
    this.spoken.clear();
    this.throttle.reset();
  }

  /**
   * Informational event (parking found, GPS lost…). Queued after the current
   * utterance, never repeated within the cooldown for the same key.
   */
  announceEvent(key: string, text: string, options: Partial<ThrottleOptions> = {}): boolean {
    if (this.silent) return false;
    const allowed = this.throttle.allow(key, Date.now(), {
      cooldownMs: options.cooldownMs ?? VOICE_EVENT_CONFIG.repeatCooldownMs,
      category: options.category,
      categoryGapMs: options.categoryGapMs,
    });
    if (allowed) this.speak(text);
    return allowed;
  }

  /**
   * Decide + speak the appropriate prompt for the upcoming maneuver.
   * @param stepKey     stable id for the maneuver (e.g. its index in the route)
   * @param instruction the localized instruction text
   * @param distanceM   metres to the maneuver
   * @param speedMps    current speed (m/s) or null
   */
  maybeAnnounce(
    stepKey: string | number,
    instruction: string,
    distanceM: number,
    speedMps: number | null,
  ): void {
    if (this.silent) return;

    const stage = this.pickStage(instruction, distanceM, speedMps);
    if (!stage) return;

    const key = `${stepKey}:${stage.role}`;
    if (this.spoken.has(key)) return;
    this.spoken.add(key);
    this.speak(stage.text);
  }

  /**
   * Speak an arbitrary phrase immediately, cancelling anything mid-utterance
   * (used for "Route recalculated." / arrival, where the previous announcement
   * is now outdated).
   */
  announceNow(text: string): void {
    if (this.silent) return;
    this.stopSpeaking();
    this.speak(text);
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private pickStage(
    instruction: string,
    distanceM: number,
    speedMps: number | null,
  ): Stage | null {
    // Early-warning distance grows with speed so highway prompts land in time.
    const early = Math.max(500, Math.round((speedMps ?? 0) * VOICE_LOOKAHEAD_SECONDS));

    if (distanceM <= VOICE_IMMEDIATE_DISTANCE_M) {
      return { role: 3, text: instruction };
    }
    if (distanceM <= 50) {
      return { role: 2, text: ahead(50, instruction) };
    }
    if (distanceM <= 200) {
      return { role: 1, text: ahead(200, instruction) };
    }
    if (distanceM <= early) {
      return { role: 0, text: ahead(distanceM, instruction) };
    }
    return null;
  }

  private async resolveVoice(): Promise<void> {
    const wanted = getLanguage();
    if (this.voiceFor === wanted) return;
    this.voiceFor = wanted;
    this.language = LANGUAGE_TAGS[wanted];
    this.voiceId = undefined;
    // A phone that failed in one language may well speak another.
    this.available = true;
    try {
      const voices = await Speech.getAvailableVoicesAsync();
      if (this.voiceFor !== wanted || !voices || voices.length === 0) return;
      for (const lang of VOICE_TAGS[wanted]) {
        const match = voices.find(v =>
          v.language?.toLowerCase().startsWith(lang.toLowerCase()),
        );
        if (match) {
          this.language = match.language;
          this.voiceId = match.identifier;
          return;
        }
      }
      // No voice for this language: don't force another one — the phone's
      // default for the language tag speaks.
    } catch {
      // getAvailableVoicesAsync unsupported — stick with the language tag.
    }
  }

  private speak(text: string): void {
    void this.resolveVoice();
    try {
      Speech.speak(text, {
        language: this.language,
        voice: this.voiceId,
        pitch: 1.0,
        rate: 1.0,
        onError: () => { this.available = false; },
      });
    } catch {
      // TTS unavailable on this device — degrade silently (UI still shows text).
      this.available = false;
    }
  }

  private stopSpeaking(): void {
    try {
      Speech.stop();
    } catch {
      /* ignore */
    }
  }
}

/** "In 200 meters, turn left…" */
function ahead(meters: number, instruction: string): string {
  return t('In {distance}, {instruction}', { distance: spokenDistance(meters), instruction: lower(instruction) });
}

// Lower-case the first letter for mid-sentence prompts ("In 200 meters, turn…").
function lower(s: string): string {
  return s.length > 0 ? s[0].toLowerCase() + s.slice(1) : s;
}
