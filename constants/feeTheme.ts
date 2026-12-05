// ─── Fee status visual language (pure — no react-native imports) ─────────────
// Blue = a parking whose fee is not known (the plain "P" colour — most Málaga
// parkings), green = free (dark when verified, lighter when unverified),
// purple = free at some times, orange = paid, amber = disputed. Unknown never
// looks like free: the colours differ and the label always says "Fee unknown".

import { FeeStatus } from '../shared/parking/model';

export type ParkingTone = 'free' | 'likely' | 'conditional' | 'paid' | 'unknown' | 'review';

export interface ToneStyle {
  accent: string;
  deep:   string;
  /** Translucent fill for a zone on the map. */
  fill:   string;
  /** Stronger fill for the selected zone. */
  selectedFill: string;
  glyph:  string;
  label:  string;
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

export const FEE_FILTER_LABELS = {
  all:         'All parking',
  free:        'Free now',
  conditional: 'Free at times',
  paid:        'Paid',
} as const;
