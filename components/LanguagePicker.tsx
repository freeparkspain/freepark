import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { t } from '../i18n';
import { LANGUAGE_NAMES, LANGUAGE_SETTINGS } from '../i18n/languages';
import { MAX_FONT_SCALE_BODY, MIN_TAP_TARGET } from '../constants/ui';
import { useParkingStore } from '../store/useParkingStore';
import { ButtonLabel } from './ButtonLabel';

// ─── LanguagePicker ───────────────────────────────────────────────────────────
// One tap per language, each written in its own words so it can be found again
// from any other language. The choice applies at once and is remembered.
export const LanguagePicker: React.FC = () => {
  const setting = useParkingStore((s) => s.language);
  const setLanguage = useParkingStore((s) => s.setLanguage);
  return (
    <>
      <View style={styles.row}>
        {LANGUAGE_SETTINGS.map((option) => {
          const selected = option === setting;
          return (
            <TouchableOpacity
              key={option}
              style={[styles.chip, selected && styles.chipSelected]}
              onPress={() => setLanguage(option)}
              activeOpacity={0.85}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
            >
              <ButtonLabel style={[styles.chipText, selected && styles.chipTextSelected]}>
                {option === 'auto' ? t('Phone language') : LANGUAGE_NAMES[option]}
              </ButtonLabel>
            </TouchableOpacity>
          );
        })}
      </View>
      <Text style={styles.hint} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
        {t('Texts and voice guidance. The map’s own names follow your phone.')}
      </Text>
    </>
  );
};

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: MIN_TAP_TARGET, borderRadius: MIN_TAP_TARGET / 2, paddingHorizontal: 14,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF',
  },
  chipSelected: { borderColor: '#2563EB', backgroundColor: '#EFF6FF' },
  chipText: { fontSize: 14, fontWeight: '700', color: '#334155' },
  chipTextSelected: { color: '#1D4ED8' },
  hint: { fontSize: 12, color: '#64748B', marginTop: 8 },
});
