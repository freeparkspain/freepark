import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { AppIcon } from "./AppIcon";
import { RecentPlacesList } from "./RecentPlacesList";
import {
  CONTROL_FONT_SIZE, CONTROL_HEIGHT, CONTROL_ICON_SIZE, MAX_FONT_SCALE_BODY, MAX_FONT_SCALE_CONTROL, MIN_TAP_TARGET,
} from "../constants/ui";
import { t } from "../i18n";
import { useParkingStore } from "../store/useParkingStore";
import { RecentPlace } from "../types/recentPlaces";
import {
  LatestSearchRequest,
  SearchResult,
  parsePhotonResponse,
} from "../utils/photon";

// Photon (komoot) — OSM-based, no API key, no User-Agent requirement.
// Coordinates are GeoJSON order: [longitude, latitude].
interface SearchBarProps {
  onLocationSelect?: (
    latitude: number,
    longitude: number,
    addr?: string,
  ) => void;
  onClear?: () => void;
  /** A "Recent" entry was tapped (the field shows its title only for addresses). */
  onRecentSelect?: (place: RecentPlace) => void;
  /** Tallest the dropdowns may be (space between this row and the keyboard). */
  dropdownMaxHeight?: number;
  /** Dropdowns span the whole header row, not just the field. */
  dropdownWidth?: number;
}

// Icons in the field stay small; their touch area reaches 44 pt.
const ICON_HIT_SLOP = { top: 12, bottom: 12, left: 12, right: 12 };

// lat/lon bias toward Málaga city centre — Photon returns closest results first.
const PHOTON_URL =
  "https://photon.komoot.io/api/?limit=5&lat=36.7213&lon=-4.4214";

export const SearchBar: React.FC<SearchBarProps> = ({
  onLocationSelect,
  onClear,
  onRecentSelect,
  dropdownMaxHeight,
  dropdownWidth,
}) => {
  const [query, setQuery] = useState("");
  // The Recent list shows while the field is focused and empty (Google Maps).
  const [focused, setFocused] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recentPlaces = useParkingStore((s) => s.recentPlaces);
  const removeRecentPlace = useParkingStore((s) => s.removeRecentPlace);
  const clearRecentPlaces = useParkingStore((s) => s.clearRecentPlaces);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRequest = useRef(new LatestSearchRequest()).current;

  useEffect(() => () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    if (blurTimer.current) clearTimeout(blurTimer.current);
    latestRequest.invalidate();
  }, [latestRequest]);

  const handleFocus = useCallback(() => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    setFocused(true);
  }, []);

  // Hide one tick after blur, so a tap on a Recent row is handled first.
  const handleBlur = useCallback(() => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = setTimeout(() => setFocused(false), 0);
  }, []);

  const handleRecentSelect = useCallback(
    (place: RecentPlace) => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      latestRequest.invalidate();
      setLoading(false);
      setResults([]);
      setError(null);
      // Only an address belongs in the field; a pin or a parking has its own sheet.
      setQuery(place.kind === "search" ? place.title : "");
      onRecentSelect?.(place);
      Keyboard.dismiss();
    },
    [latestRequest, onRecentSelect],
  );

  const fetchResults = useCallback(
    async (text: string): Promise<SearchResult[]> => {
      if (text.trim().length < 3) {
        setResults([]);
        return [];
      }
      const { requestId, controller } = latestRequest.start();
      setLoading(true);
      setError(null);
      try {
        const url = `${PHOTON_URL}&q=${encodeURIComponent(text)}`;
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data: unknown = await response.json();
        const parsed = parsePhotonResponse(data);
        if (!latestRequest.isCurrent(requestId)) return [];
        setResults(parsed);
        return parsed;
      } catch (err) {
        if (!latestRequest.isCurrent(requestId)) return [];
        console.warn("[SearchBar] fetch failed:", err);
        setError(t("Could not load results. Try again."));
        setResults([]);
        return [];
      } finally {
        if (latestRequest.isCurrent(requestId)) {
          latestRequest.finish(requestId);
          setLoading(false);
        }
      }
    },
    [latestRequest],
  );

  const handleChangeText = useCallback(
    (text: string) => {
      setQuery(text);
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      latestRequest.invalidate();
      setLoading(false);
      setResults([]);
      if (text.trim().length < 3) {
        if (text.trim().length === 0) setError(null);
        return;
      }
      debounceTimer.current = setTimeout(() => { void fetchResults(text); }, 500);
    },
    [fetchResults, latestRequest],
  );

  const handleSelect = useCallback(
    (result: SearchResult) => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      latestRequest.invalidate();
      setLoading(false);
      // The camera move to the selected result lives in MapScreen's
      // onLocationSelect — it used to ALSO happen here (a second
      // animateToRegion on the same mapRef, to a slightly different zoom
      // level, fired in the same tick), which raced the two animations
      // against each other and made every search selection visibly jerk.
      onLocationSelect?.(result.latitude, result.longitude, result.displayName);
      setQuery(result.displayName);
      setResults([]);
      Keyboard.dismiss();
    },
    [latestRequest, onLocationSelect],
  );

  // Unified trigger: suggestion tap / Return key / search icon tap.
  const handleSubmit = useCallback(async () => {
    const first =
      results.length > 0 ? results[0] : (await fetchResults(query))[0];
    if (first) handleSelect(first);
  }, [results, query, fetchResults, handleSelect]);

  const handleClear = useCallback(() => {
    setQuery("");
    setResults([]);
    setError(null);
    setLoading(false);
    onClear?.();
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    latestRequest.invalidate();
    Keyboard.dismiss();
  }, [latestRequest, onClear]);

  return (
    // flex-1 — parent (MapScreen header row) controls position and width
    <View className="flex-1">
      <View className="flex-row items-center bg-white rounded-full px-4 shadow-md" style={{ height: CONTROL_HEIGHT }}>
        <TouchableOpacity
          onPress={handleSubmit}
          hitSlop={ICON_HIT_SLOP}
          accessibilityRole="button"
          accessibilityLabel={t("Search destination")}
        >
          <AppIcon
            name="search-outline"
            size={CONTROL_ICON_SIZE}
            color="#334155"
            style={{ marginRight: 8 }}
          />
        </TouchableOpacity>
        <TextInput
          className="flex-1 text-gray-800"
          // No platform padding: the row's fixed height centres the text.
          style={{ fontSize: CONTROL_FONT_SIZE, paddingVertical: 0, minWidth: 0 }}
          maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}
          placeholder={t("Search address")}
          placeholderTextColor="#9CA3AF"
          value={query}
          onChangeText={handleChangeText}
          onFocus={handleFocus}
          onBlur={handleBlur}
          returnKeyType="search"
          onSubmitEditing={handleSubmit}
          autoCorrect={false}
          autoCapitalize="none"
        />
        {loading && (
          <ActivityIndicator
            size="small"
            color="#3B82F6"
            style={{ marginLeft: 8 }}
          />
        )}
        {!loading && query.length > 0 && (
          <TouchableOpacity
            onPress={handleClear}
            hitSlop={ICON_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={t("Clear search")}
          >
            <AppIcon
              name="close-circle-outline"
              size={CONTROL_ICON_SIZE}
              color="#94A3B8"
              style={{ marginLeft: 8 }}
            />
          </TouchableOpacity>
        )}
      </View>

      {error !== null && (
        <View className="bg-white mt-1 rounded-2xl px-4 py-3 shadow-md">
          <Text className="text-xs text-red-500" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{error}</Text>
        </View>
      )}

      {results.length > 0 && (
        <ScrollView
          className="bg-white mt-1 rounded-2xl shadow-md"
          style={{ maxHeight: dropdownMaxHeight, width: dropdownWidth, flexGrow: 0 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {results.map((item, index) => (
            <TouchableOpacity
              key={item.key}
              onPress={() => handleSelect(item)}
              activeOpacity={0.7}
              className={`justify-center px-4 py-3${index < results.length - 1 ? " border-b border-gray-100" : ""}`}
              style={{ minHeight: MIN_TAP_TARGET }}
            >
              <Text className="text-xs text-gray-800" numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {item.displayName}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {focused && onRecentSelect && query.trim() === "" && results.length === 0 && (
        <View style={{ width: dropdownWidth }}>
          <RecentPlacesList
            places={recentPlaces}
            maxHeight={dropdownMaxHeight}
            onSelect={handleRecentSelect}
            onRemove={removeRecentPlace}
            onClear={clearRecentPlaces}
          />
        </View>
      )}
    </View>
  );
};
