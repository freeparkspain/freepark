import React, { useState } from 'react';
import { Alert, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { RecentPlace } from '../types/recentPlaces';
import {
  DESTINATION_ICON_COLOR, DESTINATION_ICON_SIZE, DESTINATION_KIND_ICON, DESTINATION_KIND_LABEL,
} from '../constants/destinationKinds';
import { MAX_FONT_SCALE_BODY, MAX_FONT_SCALE_CONTROL, MIN_TAP_TARGET } from '../constants/ui';
import { relativeAge } from '../utils/parkingFee';
import { localizeSavedLabel } from '../utils/savedLabels';
import { t } from '../i18n';
import { AppIcon } from './AppIcon';

interface RecentPlacesListProps {
  places:   RecentPlace[];
  /** Tallest the dropdown may be (space between the search row and keyboard). */
  maxHeight?: number;
  onSelect: (place: RecentPlace) => void;
  onRemove: (id: string) => void;
  onClear:  () => void;
}

const HEADER_MIN_HEIGHT = 36;
const ROW_MIN_HEIGHT = 52;
const REMOVE_ICON_SIZE = 18;
const HIT_SLOP = { top: 6, bottom: 6, left: 6, right: 6 };

/** "Parking · 3 days ago" */
function subtitle(place: RecentPlace, nowMs: number): string {
  const age = relativeAge(new Date(place.usedAt).toISOString(), nowMs);
  const kind = t(DESTINATION_KIND_LABEL[place.kind]);
  return age ? `${kind} · ${age}` : kind;
}

// ─── RecentPlacesList ─────────────────────────────────────────────────────────
// Under the focused, empty search field (like Google Maps): places the user
// chose before — searched addresses, dropped pins, parkings driven to. Stored
// on this phone only. No fee status is shown: it would be stale.
export const RecentPlacesList: React.FC<RecentPlacesListProps> = ({
  places, maxHeight, onSelect, onRemove, onClear,
}) => {
  // "3 days ago" is measured from when the list opened (it is short-lived).
  const [nowMs] = useState(() => Date.now());

  const confirmClear = () => {
    Alert.alert(t('Clear history?'), t('This removes all recent places from this phone.'), [
      { text: t('Cancel'), style: 'cancel' },
      { text: t('Clear history'), style: 'destructive', onPress: onClear },
    ]);
  };

  return (
    <View className="bg-white mt-1 rounded-2xl shadow-md overflow-hidden" style={{ maxHeight }}>
      <View className="flex-row items-center justify-between px-4" style={{ minHeight: HEADER_MIN_HEIGHT }}>
        <Text
          className="text-xs font-extrabold uppercase tracking-wide text-slate-500"
          maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}
        >
          {t('Recent')}
        </Text>
        {places.length > 0 && (
          <TouchableOpacity
            onPress={confirmClear}
            hitSlop={HIT_SLOP}
            className="justify-center"
            style={{ minHeight: MIN_TAP_TARGET }}
            accessibilityRole="button"
            accessibilityLabel={t('Clear history')}
          >
            <Text className="text-[13px] font-bold text-slate-500" maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}>
              {t('Clear history')}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>
        {places.length === 0 ? (
          <View className="flex-row items-center px-4 py-3 gap-3" style={{ minHeight: ROW_MIN_HEIGHT }}>
            <AppIcon name="information-circle-outline" size={DESTINATION_ICON_SIZE} color="#64748B" />
            <Text className="flex-1 text-xs text-slate-500" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              {t('Search an address, or long-press the map to drop a pin. Places you choose are saved here.')}
            </Text>
          </View>
        ) : (
          places.map((place) => (
            <View
              key={place.id}
              className="flex-row items-center border-b border-gray-100 pl-4"
              style={{ minHeight: ROW_MIN_HEIGHT }}
            >
              <TouchableOpacity
                onPress={() => onSelect(place)}
                activeOpacity={0.7}
                className="flex-1 flex-row items-center gap-3 py-2"
                style={{ minWidth: 0 }}
                accessibilityRole="button"
                accessibilityLabel={`${localizeSavedLabel(place.title)}, ${subtitle(place, nowMs)}`}
              >
                <View className="w-9 h-9 rounded-full bg-blue-50 items-center justify-center">
                  <AppIcon
                    name={DESTINATION_KIND_ICON[place.kind]}
                    size={DESTINATION_ICON_SIZE}
                    color={DESTINATION_ICON_COLOR}
                  />
                </View>
                <View className="flex-1" style={{ minWidth: 0 }}>
                  <Text
                    className="text-sm font-bold text-gray-900"
                    numberOfLines={1}
                    maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}
                  >
                    {localizeSavedLabel(place.title)}
                  </Text>
                  <Text className="text-xs text-slate-500" numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    {subtitle(place, nowMs)}
                  </Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => onRemove(place.id)}
                className="items-center justify-center"
                style={{ width: MIN_TAP_TARGET, height: MIN_TAP_TARGET }}
                accessibilityRole="button"
                accessibilityLabel={t('Remove {place} from history', { place: localizeSavedLabel(place.title) })}
              >
                <AppIcon name="close" size={REMOVE_ICON_SIZE} color="#94A3B8" />
              </TouchableOpacity>
            </View>
          ))
        )}
        <Text
          className="text-[11px] text-slate-400 text-center py-2"
          maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}
        >
          {t('Saved on this phone only.')}
        </Text>
      </ScrollView>
    </View>
  );
};
