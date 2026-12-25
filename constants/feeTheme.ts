// ─── Fee status visual language (pure — no react-native imports) ─────────────
// Blue = a parking whose fee is not known (the plain "P" colour — most Málaga
// parkings), green = free (dark when verified, lighter when unverified),
// purple = free at some times, orange = paid, amber = disputed, magenta = only
// for a shop's customers. Unknown never
// looks like free: the colours differ and the label always says "Fee unknown".

// Labels are message keys (English) — show them through t().

import type { TextKey } from '../i18n';
import { AccessLevel, FeeStatus } from '../shared/parking/model';

export type ParkingTone = 'free' | 'likely' | 'conditional' | 'paid' | 'unknown' | 'review' | 'customers';

export interface ToneStyle {
  accent: string;
  deep:   string;
  /** Translucent fill for a zone on the map. */
  fill:   string;
  /** Stronger fill for the selected zone. */
  selectedFill: string;
  glyph:  string;
  label:  TextKey;
  /** Badge background / text for cards. */
  badgeBg:   string;
  badgeText: string;
}

export const TONE_STYLES: Readonly<Record<ParkingTone, ToneStyle>> = {
  free: {
    accent: '#15803D', deep: '#166534', fill: 'rgba(21,128,61,0.24)', selectedFill: 'rgba(21,128,61,0.38)',
    glyph: 'P', label: 'Free · verified', badgeBg: '#DCFCE7', badgeText: '#166534',
  },
  likely: {
    accent: '#16A34A', deep: '#15803D', fill: 'rgba(22,163,74,0.20)', selectedFill: 'rgba(22,163,74,0.34)',
    glyph: 'P', label: 'Free · unverified', badgeBg: '#F0FDF4', badgeText: '#166534',
  },
  conditional: {
    accent: '#7C3AED', deep: '#5B21B6', fill: 'rgba(124,58,237,0.20)', selectedFill: 'rgba(124,58,237,0.34)',
    glyph: 'P', label: 'Free at times', badgeBg: '#EDE9FE', badgeText: '#5B21B6',
  },
  paid: {
    accent: '#F97316', deep: '#C2410C', fill: 'rgba(249,115,22,0.22)', selectedFill: 'rgba(249,115,22,0.36)',
    glyph: '€', label: 'Paid', badgeBg: '#FFEDD5', badgeText: '#C2410C',
  },
  // The plain parking blue: a parking IS there; the label says the price is
  // not known. Never green (free) — missing data is not a free claim.
  unknown: {
    accent: '#1A73E8', deep: '#0B57D0', fill: 'rgba(26,115,232,0.20)', selectedFill: 'rgba(26,115,232,0.34)',
    glyph: 'P', label: 'Fee unknown', badgeBg: '#E8F0FE', badgeText: '#0B57D0',
  },
  review: {
    accent: '#D97706', deep: '#B45309', fill: 'rgba(217,119,6,0.20)', selectedFill: 'rgba(217,119,6,0.34)',
    glyph: '!', label: 'Needs review', badgeBg: '#FEF3C7', badgeText: '#92400E',
  },
  // Free of charge, but only for the customers of a shop. Its own colour: grey
  // reads as "disabled" on the map, and green / purple would promise "free".
  customers: {
    accent: '#BE185D', deep: '#9D174D', fill: 'rgba(190,24,93,0.16)', selectedFill: 'rgba(190,24,93,0.30)',
    glyph: 'P', label: 'Customers only', badgeBg: '#FCE7F3', badgeText: '#9D174D',
  },
};

export function toneForStatus(status: FeeStatus): ParkingTone {
  switch (status) {
    case 'confirmed_free': return 'free';
    case 'likely_free':    return 'likely';
    case 'conditional':    return 'conditional';
    case 'paid':           return 'paid';
    case 'needs_review':   return 'review';
    default:               return 'unknown';
  }
}

/**
 * Tone of a resolved parking. A car park that is free ONLY for a shop's
 * customers must not look free (nor "free at times") to everybody else. Paid,
 * unknown and disputed ones keep their own colour.
 */
export function toneForInfo(info: { status: FeeStatus; access: AccessLevel }): ParkingTone {
  const tone = toneForStatus(info.status);
  return info.access === 'customers' && (tone === 'free' || tone === 'likely' || tone === 'conditional')
    ? 'customers' : tone;
}

export const FEE_FILTER_LABELS = {
  all:         'All parking',
  free:        'Free now',
  conditional: 'Free at times',
  paid:        'Paid',
} as const;

/** What each colour means, in the same words everywhere (Map view legend,
 *  the details screen's answer card). Never claims a space is available. */
export interface ToneExplanation {
  title:    TextKey;
  text:     TextKey;
  /** Second sentence for statuses that must not be read as free. */
  caution?: TextKey;
}

export const TONE_EXPLANATIONS: Readonly<Record<ParkingTone, ToneExplanation>> = {
  free:        { title: 'Free — verified', text: 'An official source, a recent survey, a moderator or several user reports confirm it.' },
  likely:      { title: 'Free — not verified', text: 'One source says free; nobody has confirmed it. Check the signs.' },
  conditional: { title: 'Free at times', text: 'Free only at certain hours or with limits.' },
  paid:        { title: 'Paid', text: 'A source says you pay here.' },
  unknown: {
    title: 'Fee unknown',
    text: 'There is parking here, but no source says the price. Check the signs.',
    caution: 'Unknown does not mean free.',
  },
  review: {
    title: 'Needs review',
    text: 'Sources disagree.',
    caution: 'We cannot say if it is free. Check the signs.',
  },
  customers: {
    title: 'Customers only',
    text: 'Car park of a shop or business.',
    caution: 'Only for its customers — check the signs.',
  },
};

/** A confirmed-free record whose confirmation no longer counts (stale or
 *  expired) — shown in the "not verified" style. */
export const EXPIRED_CONFIRMATION_EXPLANATION: TextKey =
  'It was confirmed, but the confirmation has expired. Check the signs.';

/** Legend order: free first, then the less certain and the paid ones. */
export const TONE_ORDER: readonly ParkingTone[] = ['free', 'likely', 'conditional', 'paid', 'unknown', 'review', 'customers'];

/** One-word filter names for the pill next to the search field (full names
 *  in the filter menu and in accessibility labels). */
export const FEE_FILTER_SHORT_LABELS = {
  all:         'All',
  free:        'Free',
  conditional: 'At times',
  paid:        'Paid',
} as const;

/** Pill label for the free filter with "Include unverified free" on. */
export const FREE_WITH_UNVERIFIED_SHORT_LABEL: TextKey = 'Free + unverified';
