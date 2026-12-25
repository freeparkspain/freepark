import React, { useState } from 'react';
import { StyleSheet, Switch, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { useParkingStore } from '../store/useParkingStore';
import { t } from '../i18n';
import { AppIcon } from './AppIcon';
import { TRIP_PARKING_CONFIG } from '../constants/tripParking';
import { MAX_FONT_SCALE_BODY, ROUND_BUTTON_ICON_SIZE, ROUND_BUTTON_SIZE, SCREEN_GUTTER } from '../constants/ui';

const PANEL_MAX_WIDTH = 270;

interface Props {
  bottom: number;
}

// Persistent voice settings (separate from the in-trip mute button, which only
// silences the current trip). Shown while browsing — not while driving.
export const VoiceSettingsButton: React.FC<Props> = ({ bottom }) => {
  const [open, setOpen] = useState(false);
  const { width: windowWidth } = useWindowDimensions();
  const voiceEnabled = useParkingStore((s) => s.voiceEnabled);
  const setVoiceEnabled = useParkingStore((s) => s.setVoiceEnabled);
  const parkingVoiceEnabled = useParkingStore((s) => s.parkingVoiceEnabled);
  const setParkingVoiceEnabled = useParkingStore((s) => s.setParkingVoiceEnabled);

  return (
    <View style={[styles.container, { bottom }]} pointerEvents="box-none">
      {open && (
        <View style={[styles.panel, { width: Math.min(PANEL_MAX_WIDTH, windowWidth - 2 * SCREEN_GUTTER) }]}>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.label} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{t('Voice guidance')}</Text>
              <Text style={styles.hint} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{t('Turn-by-turn and trip events')}</Text>
            </View>
            <Switch value={voiceEnabled} onValueChange={setVoiceEnabled} accessibilityLabel={t('Voice guidance')} />
          </View>
          {TRIP_PARKING_CONFIG.suggestionsEnabled && <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={[styles.label, !voiceEnabled && styles.disabled]} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {t('Parking announcements')}
              </Text>
              <Text style={styles.hint} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {t('"Free parking found…" while driving')}
              </Text>
            </View>
            <Switch
              value={parkingVoiceEnabled && voiceEnabled}
              disabled={!voiceEnabled}
              onValueChange={setParkingVoiceEnabled}
              accessibilityLabel={t('Spoken parking suggestions')}
            />
          </View>}
        </View>
      )}
      <TouchableOpacity
        style={styles.button}
        onPress={() => setOpen((value) => !value)}
        accessibilityRole="button"
        accessibilityLabel={t('Voice settings')}
      >
        <AppIcon name={voiceEnabled ? 'volume-high-outline' : 'volume-mute-outline'} size={ROUND_BUTTON_ICON_SIZE} color="#0878F9" />
      </TouchableOpacity>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { position: 'absolute', right: SCREEN_GUTTER, alignItems: 'flex-end' },
  button: {
    backgroundColor: 'white', width: ROUND_BUTTON_SIZE, height: ROUND_BUTTON_SIZE, borderRadius: ROUND_BUTTON_SIZE / 2,
    alignItems: 'center', justifyContent: 'center',
    elevation: 4, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 4, shadowOffset: { width: 0, height: 2 },
  },
  panel: {
    marginBottom: 10, padding: 12, borderRadius: 16, backgroundColor: 'white',
    elevation: 8, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  rowText: { flex: 1, paddingRight: 8 },
  label: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  disabled: { color: '#94A3B8' },
  hint: { fontSize: 11, color: '#64748B', marginTop: 1 },
});
