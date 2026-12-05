import React, { useState } from "react";
import { ScrollView, Switch, Text, TouchableOpacity, View, useWindowDimensions } from "react-native";
import { useParkingStore, MIN_STAY_CHOICES } from "../store/useParkingStore";
import { FEE_FILTERS, FeeFilter } from "../shared/parking/eligibility";
import { FEE_FILTER_LABELS, TONE_STYLES } from "../constants/feeTheme";
import { PARKING_KIND_GROUPS, PARKING_KIND_GROUP_LABELS } from "../constants/mapDisplay";
import { CONTROL_FONT_SIZE, CONTROL_HEIGHT, CONTROL_ICON_SIZE } from "../constants/ui";
import { AppIcon } from "./AppIcon";

interface Props {
  /** Number of parking spots currently visible under the active filter. */
  count?: number;
}

const FILTER_HINTS: Record<FeeFilter, string> = {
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

const SectionTitle = ({ children }: { children: string }) => (
  <Text className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">{children}</Text>
);

// Filter pill next to the search bar: price, type, unverified data and stay
// length. How parkings are drawn and what the colours mean live in the
// "Map view" sheet (round button on the map).
// No absolute positioning of the pill itself — parent (MapScreen header row)
// controls placement; the menu drops down below it.
export const FilterToggle: React.FC<Props> = ({ count }) => {
  const [open, setOpen] = useState(false);
  const { height: windowHeight } = useWindowDimensions();
  const feeFilter = useParkingStore((s) => s.feeFilter);
  const setFeeFilter = useParkingStore((s) => s.setFeeFilter);
  const includeUnverifiedFree = useParkingStore((s) => s.includeUnverifiedFree);
  const setIncludeUnverifiedFree = useParkingStore((s) => s.setIncludeUnverifiedFree);
  const minStayMinutes = useParkingStore((s) => s.minStayMinutes);
  const setMinStayMinutes = useParkingStore((s) => s.setMinStayMinutes);
  const hiddenKinds = useParkingStore((s) => s.hiddenKinds);
  const toggleKind = useParkingStore((s) => s.toggleKind);
  const active = feeFilter !== "all" || hiddenKinds.length > 0;

  return (
    <View>
      <TouchableOpacity
        onPress={() => setOpen((value) => !value)}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={`Parking filter: ${FEE_FILTER_LABELS[feeFilter]}`}
        className={`flex-row items-center gap-1.5 rounded-full px-3.5 shadow-md ${active ? "bg-blue-500" : "bg-white"}`}
        style={{ height: CONTROL_HEIGHT }}
      >
        <AppIcon name="options-outline" size={CONTROL_ICON_SIZE - 2} color={active ? "#FFFFFF" : "#334155"} />
        <Text
          className={`font-semibold ${active ? "text-white" : "text-gray-700"}`}
          style={{ fontSize: CONTROL_FONT_SIZE }}
        >
          {FEE_FILTER_LABELS[feeFilter]}
        </Text>
        {count !== undefined && (
          <View className={`rounded-full px-2 py-0.5 ${active ? "bg-blue-400" : "bg-gray-100"}`}>
            <Text className={`text-xs font-bold ${active ? "text-white" : "text-gray-600"}`}>
              {count}
            </Text>
          </View>
        )}
      </TouchableOpacity>

      {open && (
        <View
          className="absolute right-0 w-80 rounded-2xl bg-white shadow-lg"
          style={{ top: CONTROL_HEIGHT + 8, elevation: 12, maxHeight: windowHeight * MENU_MAX_HEIGHT_RATIO }}
        >
          <ScrollView contentContainerStyle={{ padding: 14, gap: 14 }} showsVerticalScrollIndicator={false}>
            {/* Price */}
            <View>
              <SectionTitle>Price</SectionTitle>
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
                      style={{ height: 40, width: "48%" }}
                    >
                      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: FILTER_DOT[filter] }} />
                      <Text
                        className={`text-sm font-semibold ${selected ? "text-blue-700" : "text-gray-800"}`}
                        numberOfLines={1}
                      >
                        {FEE_FILTER_LABELS[filter]}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text className="mt-1 text-xs text-gray-500">{FILTER_HINTS[feeFilter]}</Text>
            </View>

            {/* Type */}
            <View>
              <SectionTitle>Type</SectionTitle>
              <View className="flex-row gap-2">
                {PARKING_KIND_GROUPS.map((kind) => {
                  const shown = !hiddenKinds.includes(kind);
                  return (
                    <TouchableOpacity
                      key={kind}
                      onPress={() => toggleKind(kind)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: shown }}
                      className={`flex-1 flex-row items-center justify-center gap-1 rounded-xl ${
                        shown ? "bg-blue-50 border border-blue-500" : "bg-gray-100 border border-gray-100"
                      }`}
                      style={{ height: 40 }}
                    >
                      <AppIcon
                        name={shown ? "checkmark-circle" : "ellipse-outline"}
                        size={16}
                        color={shown ? "#2563EB" : "#94A3B8"}
                      />
                      <Text className={`text-sm font-semibold ${shown ? "text-blue-700" : "text-gray-500"}`}>
                        {PARKING_KIND_GROUP_LABELS[kind]}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Unverified free */}
            <View className="flex-row items-center">
              <View className="flex-1 pr-2">
                <Text className="text-sm font-semibold text-gray-800">Include unverified free</Text>
                <Text className="text-xs text-gray-500">
                  Free according to OpenStreetMap only — check signs on site
                </Text>
              </View>
              <Switch
                value={includeUnverifiedFree}
                onValueChange={setIncludeUnverifiedFree}
                accessibilityLabel="Include unverified free parking"
              />
            </View>

            {/* Stay */}
            <View>
              <SectionTitle>I need to park for</SectionTitle>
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
                      style={{ height: 32 }}
                    >
                      <Text className={`text-xs font-semibold ${selected ? "text-white" : "text-gray-700"}`}>
                        {minutes < 60 ? `${minutes} min` : `${minutes / 60} h`}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <TouchableOpacity
              onPress={() => setOpen(false)}
              accessibilityRole="button"
              className="items-center justify-center rounded-xl bg-blue-500"
              style={{ height: 44 }}
            >
              <Text className="text-sm font-bold text-white">Done</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      )}
    </View>
  );
};
