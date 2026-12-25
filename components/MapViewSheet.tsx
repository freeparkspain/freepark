import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useParkingStore } from '../store/useParkingStore';
import { MAP_DISPLAYS, MAP_DISPLAY_HINTS, MAP_DISPLAY_LABELS, MapDisplay } from '../constants/mapDisplay';
import { ParkingTone, TONE_EXPLANATIONS, TONE_ORDER, TONE_STYLES } from '../constants/feeTheme';
import {
  ACTION_BUTTON_HEIGHT, ACTION_BUTTON_RADIUS, MAX_FONT_SCALE_BODY, SCREEN_GUTTER,
} from '../constants/ui';
import { useOverlayFrame } from '../hooks/useOverlayFrame';
import { ButtonLabel } from './ButtonLabel';
import { AppIcon } from './AppIcon';
import { LanguagePicker } from './LanguagePicker';
import { t } from '../i18n';

interface Props {
  visible: boolean;
  onClose: () => void;
  /** Offer the language choice (not during a trip). */
  showLanguage?: boolean;
}

// ── Mini previews of the three ways to draw parkings ─────────────────────────

// Each tile is the same little street (a road across the middle) with its
// parking drawn the way that display draws it.
const Street = ({ children }: { children?: React.ReactNode }) => (
  <View style={preview.canvas}>
    <View style={preview.road} />
    {children}
  </View>
);

const ZonesPreview = () => (
  <Street>
    {/* a car park area above the road, a thick kerb line below it */}
    <View style={[preview.area, { backgroundColor: TONE_STYLES.unknown.fill, borderColor: TONE_STYLES.unknown.accent }]} />
    <View style={[preview.kerbBelow, preview.thick, { backgroundColor: TONE_STYLES.likely.accent }]} />
  </Street>
);

const LinesPreview = () => (
  <Street>
    {/* only neat stripes along the kerbs, parallel to the road */}
    <View style={[preview.kerbAbove, { left: '8%', width: '44%', backgroundColor: TONE_STYLES.unknown.accent }]} />
    <View style={[preview.kerbAbove, { left: '60%', width: '32%', backgroundColor: TONE_STYLES.paid.accent }]} />
    <View style={[preview.kerbBelow, { left: '22%', width: '62%', backgroundColor: TONE_STYLES.likely.accent }]} />
  </Street>
);

const MarkersPreview = () => (
  <Street>
    <View style={preview.badgeRow}>
      {(['unknown', 'likely', 'paid'] as const).map((tone) => (
        <View key={tone} style={preview.ring}>
          <View style={[preview.badge, { backgroundColor: TONE_STYLES[tone].accent }]}>
            <Text style={preview.glyph} allowFontScaling={false}>{TONE_STYLES[tone].glyph}</Text>
          </View>
        </View>
      ))}
    </View>
  </Street>
);

const PREVIEWS: Record<MapDisplay, () => React.ReactElement> = {
  zones: ZonesPreview,
  lines: LinesPreview,
  markers: MarkersPreview,
};

/** A colour swatch drawn the way the current display draws parkings. */
const Swatch = ({ tone, display }: { tone: ParkingTone; display: MapDisplay }) => {
  const style = TONE_STYLES[tone];
  if (display === 'markers') {
    return (
      <View style={[preview.badge, { backgroundColor: style.accent }]}>
        <Text style={preview.glyph} allowFontScaling={false}>{style.glyph}</Text>
      </View>
    );
  }
  if (display === 'lines') {
    return <View style={[styles.stripeSwatch, { backgroundColor: style.accent }]} />;
  }
  return (
    <View style={[styles.swatch, { backgroundColor: style.fill, borderColor: style.accent, borderWidth: 2 }]} />
  );
};

// ─── MapViewSheet ─────────────────────────────────────────────────────────────
// Opened from the round "map view" button on the map (like the layers button
// of Google Maps): how parkings are drawn — Zones / Lines / P markers —, the
// app's language and what each colour means.
export const MapViewSheet: React.FC<Props> = ({ visible, onClose, showLanguage = false }) => {
  const insets = useSafeAreaInsets();
  const frame = useOverlayFrame(0);
  const mapDisplay = useParkingStore((s) => s.mapDisplay);
  const setMapDisplay = useParkingStore((s) => s.setMapDisplay);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={t('Close map view')} />
      <View style={[styles.sheet, frame, { paddingBottom: insets.bottom + 16 }]}>
        <View style={styles.handle} />
        <View style={styles.header}>
          <Text style={styles.title} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{t('Map view')}</Text>
          <TouchableOpacity onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel={t('Close')}>
            <AppIcon name="close" size={24} color="#64748B" />
          </TouchableOpacity>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
          <Text style={styles.section} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{t('Show parkings as')}</Text>
          <View style={styles.tiles}>
            {MAP_DISPLAYS.map((display) => {
              const selected = display === mapDisplay;
              const Preview = PREVIEWS[display];
              return (
                <TouchableOpacity
                  key={display}
                  style={[styles.tile, selected && styles.tileSelected]}
                  onPress={() => setMapDisplay(display)}
                  activeOpacity={0.85}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${t(MAP_DISPLAY_LABELS[display])}: ${t(MAP_DISPLAY_HINTS[display])}`}
                >
                  <Preview />
                  <ButtonLabel style={[styles.tileLabel, selected && styles.tileLabelSelected]} fit>
                    {t(MAP_DISPLAY_LABELS[display])}
                  </ButtonLabel>
                </TouchableOpacity>
              );
            })}
          </View>
          <Text style={styles.hint} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{t(MAP_DISPLAY_HINTS[mapDisplay])}</Text>

          {showLanguage && (
            <>
              <Text style={[styles.section, styles.sectionGap]} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {t('Language')}
              </Text>
              <LanguagePicker />
            </>
          )}

          <Text style={[styles.section, styles.sectionGap]} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {t('What the colours mean')}
          </Text>
          {/* What every colour means — the same words as the details screen. */}
          {TONE_ORDER.map((tone) => {
            const { title, text, caution } = TONE_EXPLANATIONS[tone];
            return (
              <View key={tone} style={styles.legendRow}>
                <View style={styles.swatchBox}><Swatch tone={tone} display={mapDisplay} /></View>
                <View style={styles.legendText}>
                  <Text style={styles.legendTitle} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{t(title)}</Text>
                  <Text style={styles.legendBody} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    {caution ? `${t(text)} ${t(caution)}` : t(text)}
                  </Text>
                </View>
              </View>
            );
          })}
          <Text style={styles.note} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {t('FreePark shows where parking exists and what the rules are — not whether a space is free right now.')}
          </Text>
        </ScrollView>

        <TouchableOpacity style={styles.done} onPress={onClose} accessibilityRole="button">
          <ButtonLabel style={styles.doneText}>{t('Done')}</ButtonLabel>
        </TouchableOpacity>
      </View>
    </Modal>
  );
};

const ROAD_TOP = 20;
const ROAD_HEIGHT = 14;
const preview = StyleSheet.create({
  canvas: {
    width: '100%', height: 54, borderRadius: 10, backgroundColor: '#EEF2F6', overflow: 'hidden',
  },
  road: {
    position: 'absolute', left: 0, right: 0, top: ROAD_TOP, height: ROAD_HEIGHT,
    backgroundColor: '#FFFFFF', borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#D5DCE5',
  },
  // A car park block above the road (Zones).
  area: {
    position: 'absolute', left: '10%', width: '46%', top: 3, height: ROAD_TOP - 6,
    borderRadius: 3, borderWidth: 2,
  },
  // Kerb stripes right along the road edges.
  kerbAbove: { position: 'absolute', top: ROAD_TOP - 4, height: 4, borderRadius: 2 },
  kerbBelow: { position: 'absolute', left: '22%', width: '62%', top: ROAD_TOP + ROAD_HEIGHT, height: 4, borderRadius: 2 },
  thick: { height: 6, borderRadius: 3 },
  badgeRow: {
    position: 'absolute', left: 0, right: 0, top: ROAD_TOP + ROAD_HEIGHT / 2 - 11,
    flexDirection: 'row', justifyContent: 'space-evenly',
  },
  ring: {
    width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF',
    alignItems: 'center', justifyContent: 'center',
  },
  badge: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  glyph: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
});

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.35)' },
  sheet: {
    position: 'absolute', bottom: 0, maxHeight: '82%',
    backgroundColor: '#FFFFFF', borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingHorizontal: SCREEN_GUTTER,
  },
  handle: { width: 44, height: 5, borderRadius: 3, backgroundColor: '#E5E7EB', alignSelf: 'center', marginTop: 10 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, marginBottom: 4 },
  title: { fontSize: 18, fontWeight: '800', color: '#0F172A' },
  content: { paddingBottom: 12 },
  section: { fontSize: 12, fontWeight: '800', color: '#64748B', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 },
  sectionGap: { marginTop: 18 },
  tiles: { flexDirection: 'row', gap: 10 },
  tile: {
    flex: 1, borderRadius: 14, padding: 6, gap: 6, alignItems: 'center',
    borderWidth: 2, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF',
  },
  tileSelected: { borderColor: '#2563EB', backgroundColor: '#EFF6FF' },
  tileLabel: { fontSize: 13, fontWeight: '700', color: '#334155', marginBottom: 2 },
  tileLabelSelected: { color: '#1D4ED8' },
  hint: { fontSize: 12, color: '#64748B', marginTop: 8 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  swatchBox: { width: 30, alignItems: 'center' },
  swatch: { width: 28, height: 16, borderRadius: 4 },
  stripeSwatch: { width: 28, height: 5, borderRadius: 3 },
  legendText: { flex: 1 },
  legendTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  legendBody: { fontSize: 12, color: '#475569', marginTop: 1 },
  note: { fontSize: 12, color: '#94A3B8', marginTop: 10 },
  done: {
    minHeight: ACTION_BUTTON_HEIGHT, borderRadius: ACTION_BUTTON_RADIUS, backgroundColor: '#007AFF',
    alignItems: 'center', justifyContent: 'center', marginTop: 8,
  },
  doneText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
});
