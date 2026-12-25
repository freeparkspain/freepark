import React, { useState } from "react";
import { ScrollView, Switch, Text, TouchableOpacity, View, useWindowDimensions } from "react-native";
import { useParkingStore, MIN_STAY_CHOICES } from "../store/useParkingStore";
import { FEE_FILTERS, FeeFilter } from "../shared/parking/eligibility";
import {
  FEE_FILTER_LABELS,
  FEE_FILTER_SHORT_LABELS,
  FREE_WITH_UNVERIFIED_SHORT_LABEL,
  TONE_STYLES,
} from "../constants/feeTheme";
import { PARKING_KIND_GROUPS, PARKING_KIND_GROUP_LABELS } from "../constants/mapDisplay";
import {
  CONTROL_FONT_SIZE, CONTROL_HEIGHT, CONTROL_ICON_SIZE, MAX_FONT_SCALE_BODY, MAX_FONT_SCALE_CONTROL, MIN_TAP_TARGET,
  SCREEN_GUTTER,
} from "../constants/ui";
import { formatStayLength } from "../utils/formatStay";
import { TextKey, t } from "../i18n";
import { AppIcon } from "./AppIcon";
import { ButtonLabel } from "./ButtonLabel";

interface FilterToggleProps {
  /** Number of parking spots currently visible under the active filter. */
  count?: number;
}

const FILTER_HINTS: Record<FeeFilter, TextKey> = {
  all: "Every parking found, coloured by fee status",
  free: "Free at your arrival time for your stay — never unknown",
  conditional: "Free only at certain times or with conditions",
  paid: "Paid parking only",
};

const FILTER_DOT: Record<FeeFilter, string> = {
  all: TONE_STYLES.unknown.accent,
  free: TONE_STYLES.free.accent,
  conditional: TONE_STYLES.conditional.accent,
  paid: TONE_STYLES.paid.accent,
};

// The filter menu leaves this much of the screen below it visible.
const MENU_MAX_HEIGHT_RATIO = 0.72;
// The menu is this wide, or the screen minus its side margins if narrower.
const MENU_MAX_WIDTH = 320;
const CHIP_DOT_SIZE = 10;
// The number of parkings is shown from these screen widths up.
const COUNT_MIN_WIDTH_SHORT_LABEL = 375;
const COUNT_MIN_WIDTH = 480;

interface SectionTitleProps {
  children: string;
}

const SectionTitle = ({ children }: SectionTitleProps) => (
  <Text
    className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500"
    maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}
  >
    {children}
  </Text>
);

// Filter pill next to the search bar: price, type, unverified data and stay
// length. How parkings are drawn and what the colours mean live in the
// "Map view" sheet (round button on the map).
// No absolute positioning of the pill itself — parent (MapScreen header row)
// controls placement; the menu drops down below it.
export const FilterToggle: React.FC<FilterToggleProps> = ({ count }) => {
  const [open, setOpen] = useState(false);
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const menuWidth = Math.min(MENU_MAX_WIDTH, windowWidth - 2 * SCREEN_GUTTER);
  const feeFilter = useParkingStore((s) => s.feeFilter);
  const setFeeFilter = useParkingStore((s) => s.setFeeFilter);
  const includeUnverifiedFree = useParkingStore((s) => s.includeUnverifiedFree);
  const setIncludeUnverifiedFree = useParkingStore((s) => s.setIncludeUnverifiedFree);
  const minStayMinutes = useParkingStore((s) => s.minStayMinutes);
  const setMinStayMinutes = useParkingStore((s) => s.setMinStayMinutes);
  const hiddenKinds = useParkingStore((s) => s.hiddenKinds);
  const toggleKind = useParkingStore((s) => s.toggleKind);
  const active = feeFilter !== "all" || hiddenKinds.length > 0;
  // "Free" alone would hide that unverified free parkings are included.
  const withUnverified = feeFilter === "free" && includeUnverifiedFree;
  const pillLabel = t(withUnverified ? FREE_WITH_UNVERIFIED_SHORT_LABEL : FEE_FILTER_SHORT_LABELS[feeFilter]);

  // On narrow phones the filter's name needs the room more than the number.
  const showCount = count !== undefined
    && windowWidth >= (feeFilter === "all" ? COUNT_MIN_WIDTH_SHORT_LABEL : COUNT_MIN_WIDTH);

  return (
    <View>
      <TouchableOpacity
        onPress={() => setOpen((value) => !value)}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={t(
          withUnverified ? "Parking filter: {filter}, including unverified" : "Parking filter: {filter}",
          { filter: t(FEE_FILTER_LABELS[feeFilter]) },
        )}
        className={`flex-row items-center gap-1.5 rounded-full px-3 shadow-md ${active ? "bg-blue-500" : "bg-white"}`}
        style={{ minHeight: CONTROL_HEIGHT }}
      >
        <AppIcon name="options-outline" size={CONTROL_ICON_SIZE - 2} color={active ? "#FFFFFF" : "#334155"} />
        <ButtonLabel
          fit
          className={`font-semibold ${active ? "text-white" : "text-gray-700"}`}
          style={{ fontSize: CONTROL_FONT_SIZE }}
        >
          {pillLabel}
        </ButtonLabel>
        {showCount && (
          <View className={`rounded-full px-2 py-0.5 ${active ? "bg-blue-400" : "bg-gray-100"}`}>
            <ButtonLabel className={`text-xs font-bold ${active ? "text-white" : "text-gray-600"}`}>
              {count}
            </ButtonLabel>
          </View>
        )}
      </TouchableOpacity>

      {open && (
        <View
          className="absolute right-0 rounded-2xl bg-white shadow-lg"
          style={{
            top: CONTROL_HEIGHT + 8, elevation: 12, width: menuWidth, maxHeight: windowHeight * MENU_MAX_HEIGHT_RATIO,
          }}
        >
          <ScrollView contentContainerStyle={{ padding: 14, gap: 14 }} showsVerticalScrollIndicator={false}>
            {/* Price */}
            <View>
              <SectionTitle>{t("Price")}</SectionTitle>
              <View className="flex-row flex-wrap gap-2">
                {FEE_FILTERS.map((filter) => {
                  const selected = filter === feeFilter;
                  return (
                    <TouchableOpacity
                      key={filter}
                      onPress={() => setFeeFilter(filter)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      className={`flex-row items-center gap-2 rounded-xl px-3 ${
                        selected ? "bg-blue-50 border border-blue-500" : "bg-gray-100 border border-gray-100"
                      }`}
                      // Two per row; a longer label (other languages) takes a row of its own.
                      style={{ minHeight: MIN_TAP_TARGET, minWidth: "48%", maxWidth: "100%", flexGrow: 1 }}
                    >
                      <View
                        style={{
                          width: CHIP_DOT_SIZE, height: CHIP_DOT_SIZE, borderRadius: CHIP_DOT_SIZE / 2,
                          backgroundColor: FILTER_DOT[filter],
                        }}
                      />
                      <ButtonLabel className={`text-sm font-semibold ${selected ? "text-blue-700" : "text-gray-800"}`} fit>
                        {t(FEE_FILTER_LABELS[filter])}
                      </ButtonLabel>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text className="mt-1 text-xs text-gray-500" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {t(FILTER_HINTS[feeFilter])}
              </Text>
            </View>

            {/* Type */}
            <View>
              <SectionTitle>{t("Type")}</SectionTitle>
              <View className="flex-row flex-wrap gap-2">
                {PARKING_KIND_GROUPS.map((kind) => {
                  const shown = !hiddenKinds.includes(kind);
                  return (
                    <TouchableOpacity
                      key={kind}
                      onPress={() => toggleKind(kind)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: shown }}
                      className={`flex-row items-center justify-center gap-1 rounded-xl px-2 ${
                        shown ? "bg-blue-50 border border-blue-500" : "bg-gray-100 border border-gray-100"
                      }`}
                      style={{ minHeight: MIN_TAP_TARGET, maxWidth: "100%", flexGrow: 1 }}
                    >
                      <AppIcon
                        name={shown ? "checkmark-circle" : "ellipse-outline"}
                        size={16}
                        color={shown ? "#2563EB" : "#94A3B8"}
                      />
                      <ButtonLabel className={`text-sm font-semibold ${shown ? "text-blue-700" : "text-gray-500"}`} fit>
                        {t(PARKING_KIND_GROUP_LABELS[kind])}
                      </ButtonLabel>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Unverified free */}
            <View className="flex-row items-center">
              <View className="flex-1 pr-2">
                <Text className="text-sm font-semibold text-gray-800" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {t("Include unverified free")}
                </Text>
                <Text className="text-xs text-gray-500" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {t("Free according to OpenStreetMap only — check signs on site")}
                </Text>
              </View>
              <Switch
                value={includeUnverifiedFree}
                onValueChange={setIncludeUnverifiedFree}
                accessibilityLabel={t("Include unverified free parking")}
              />
            </View>

            {/* Stay */}
            <View>
              <SectionTitle>{t("I need to park for")}</SectionTitle>
              <View className="flex-row flex-wrap gap-1.5">
                {MIN_STAY_CHOICES.map((minutes) => {
                  const selected = minutes === minStayMinutes;
                  return (
                    <TouchableOpacity
                      key={minutes}
                      onPress={() => setMinStayMinutes(minutes)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      className={`items-center justify-center rounded-full px-3 ${selected ? "bg-blue-500" : "bg-gray-100"}`}
                      style={{ minHeight: MIN_TAP_TARGET }}
                    >
                      <ButtonLabel className={`text-xs font-semibold ${selected ? "text-white" : "text-gray-700"}`}>
                        {formatStayLength(minutes)}
                      </ButtonLabel>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <TouchableOpacity
              onPress={() => setOpen(false)}
              accessibilityRole="button"
              className="items-center justify-center rounded-xl bg-blue-500"
              style={{ minHeight: MIN_TAP_TARGET }}
            >
              <ButtonLabel className="text-sm font-bold text-white">{t("Done")}</ButtonLabel>
            </TouchableOpacity>
          </ScrollView>
        </View>
      )}
    </View>
  );
};
