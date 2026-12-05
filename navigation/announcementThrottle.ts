// ─── Spoken-event throttle (pure) ─────────────────────────────────────────────
// Keeps informational announcements (parking found, GPS lost, …) from piling up
// or repeating: the same key is spoken at most once per cooldown, and a
// category can enforce a minimum gap between different phrases.

export interface ThrottleOptions {
  /** Same key is not repeated within this window. */
  cooldownMs:  number;
  /** Optional category with its own minimum gap (e.g. 'parking'). */
  category?:   string;
  categoryGapMs?: number;
}

export class AnnouncementThrottle {
  private readonly lastByKey = new Map<string, number>();
  private readonly lastByCategory = new Map<string, number>();

  /** Returns true when the announcement may be spoken now (and records it). */
  allow(key: string, nowMs: number, options: ThrottleOptions): boolean {
    const lastKey = this.lastByKey.get(key);
    if (lastKey !== undefined && nowMs - lastKey < options.cooldownMs) return false;
    if (options.category && options.categoryGapMs) {
      const lastCategory = this.lastByCategory.get(options.category);
      if (lastCategory !== undefined && nowMs - lastCategory < options.categoryGapMs) return false;
    }
    this.lastByKey.set(key, nowMs);
    if (options.category) this.lastByCategory.set(options.category, nowMs);
    return true;
  }

  reset(): void {
    this.lastByKey.clear();
    this.lastByCategory.clear();
  }
}
