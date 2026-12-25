import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, ActivityIndicator, Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RouteProp, useRoute } from '@react-navigation/native';
import { RootStackParamList, OsmParking } from '../types/parking';
import { AppIcon, AppIconName } from '../components/AppIcon';
import { recallParking } from '../services/parking/detailsRegistry';
import { freeParkApi, describeApiError, isAbortError } from '../services/api/freeparkApi';
import { getInstallId } from '../services/installId';
import { ReportedStatus, StatusHistoryEntryDto } from '../shared/api/contract';
import { describeAccess, describeFeeRule, describeMaxStay, humanizeSchedule } from '../shared/parking/describe';
import { ResolvedFeeInfo } from '../shared/parking/model';
import { osmElementUrl } from '../shared/parking/osmObservation';
import {
  EXPIRED_CONFIRMATION_EXPLANATION,
  TONE_EXPLANATIONS,
  TONE_STYLES,
  ToneExplanation,
  toneForInfo,
} from '../constants/feeTheme';
import { MAX_FONT_SCALE_BODY, MAX_READING_WIDTH, MIN_TAP_TARGET } from '../constants/ui';
import { confirmationExpired, evaluateParking, needsSignCheck, osmElementIdOf, sourceLine, verdictLine } from '../utils/parkingFee';
import { ageWithDate, dueWithDate, isoDay, statusChangeText } from '../utils/parkingDetailsText';
import { formatStayLength } from '../utils/formatStay';
import { parkingDisplayName } from '../utils/parking';
import { useParkingStore } from '../store/useParkingStore';
import { ButtonLabel } from '../components/ButtonLabel';

/** Room under the last line of the screen. */
const BOTTOM_PADDING = 32;

type ParkingDetailsRouteProp = RouteProp<RootStackParamList, 'ParkingDetails'>;

interface InfoRowProps {
  icon: AppIconName;
  label: string;
  value: string;
}

const InfoRow: React.FC<InfoRowProps> = ({ icon, label, value }) => (
  <View className="flex-row items-start py-3 border-b border-gray-100">
    <AppIcon
      name={icon}
      size={19}
      color="#64748B"
      style={{ marginRight: 12, marginTop: 2 }}
    />
    <View className="flex-1">
      <Text className="text-xs text-gray-500 uppercase tracking-wider mb-0.5" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
        {label}
      </Text>
      <Text className="text-sm text-gray-800 font-medium leading-5" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
        {value}
      </Text>
    </View>
  </View>
);

interface SectionProps {
  title: string;
  children: React.ReactNode;
}

const Section: React.FC<SectionProps> = ({ title, children }) => (
  <View className="mt-5">
    <Text className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
      {title}
    </Text>
    <View className="bg-gray-50 rounded-2xl px-4 pt-1 pb-2">{children}</View>
  </View>
);

const CLAIM_LABEL = { free: 'free', paid: 'paid', conditional: 'paid at some times', unknown: 'no fee information' } as const;

/** "2026-12-02", or a dash when the date is missing. */
function formatDate(iso: string | null): string {
  return isoDay(iso) ?? '—';
}

const REPORT_OPTIONS: { value: ReportedStatus; label: string }[] = [
  { value: 'free', label: 'It is free' },
  { value: 'paid', label: 'It is paid' },
  { value: 'conditional', label: 'Paid only at certain times' },
  { value: 'restricted', label: 'Access is restricted (residents, customers…)' },
  { value: 'not_exist', label: 'This parking does not exist' },
];

const ReportForm: React.FC<{ parkingId: string }> = ({ parkingId }) => {
  const [choice, setChoice] = useState<ReportedStatus | null>(null);
  const [comment, setComment] = useState('');
  const [state, setState] = useState<{ kind: 'idle' | 'sending' | 'sent' | 'error'; message?: string }>({ kind: 'idle' });

  const submit = async () => {
    if (!choice || state.kind === 'sending') return;
    setState({ kind: 'sending' });
    try {
      const response = await freeParkApi.submitReport({
        parkingId,
        reportedStatus: choice,
        comment: comment.trim() || undefined,
        installId: await getInstallId(),
      });
      setState({ kind: 'sent', message: response.message });
    } catch (error) {
      setState({ kind: 'error', message: describeApiError(error) });
    }
  };

  if (state.kind === 'sent') {
    return (
      <View className="py-3 flex-row items-center gap-2">
        <AppIcon name="checkmark-circle" size={20} color="#16A34A" />
        <Text className="flex-1 text-sm text-gray-700" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{state.message}</Text>
      </View>
    );
  }

  return (
    <View className="py-2">
      <Text className="text-sm text-gray-600 mb-2" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
        What do the signs say here? A moderator checks reports before they can change the fee status. Several reports that disagree mark it for review.
      </Text>
      {REPORT_OPTIONS.map((option) => (
        <TouchableOpacity
          key={option.value}
          onPress={() => setChoice(option.value)}
          accessibilityRole="radio"
          accessibilityState={{ selected: choice === option.value }}
          className="flex-row items-center py-2"
          style={{ minHeight: MIN_TAP_TARGET }}
        >
          <AppIcon
            name={choice === option.value ? 'radio-button-on' : 'radio-button-off'}
            size={20}
            color={choice === option.value ? '#007AFF' : '#94A3B8'}
          />
          <Text className="ml-2 flex-1 text-sm text-gray-800" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {option.label}
          </Text>
        </TouchableOpacity>
      ))}
      <TextInput
        value={comment}
        onChangeText={setComment}
        maxLength={500}
        multiline
        maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}
        placeholder="Optional: e.g. sign reads 'Mon–Fri 9–14 pay, otherwise free'"
        className="mt-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800"
        style={{ minHeight: 64, textAlignVertical: 'top' }}
      />
      {state.kind === 'error' && (
        <Text className="mt-2 text-sm text-red-700" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{state.message}</Text>
      )}
      <TouchableOpacity
        onPress={submit}
        disabled={!choice || state.kind === 'sending'}
        className={`mt-3 rounded-xl px-3 items-center justify-center ${choice ? 'bg-blue-500' : 'bg-gray-300'}`}
        style={{ minHeight: MIN_TAP_TARGET }}
        accessibilityRole="button"
        accessibilityState={{ disabled: !choice || state.kind === 'sending' }}
      >
        {state.kind === 'sending'
          ? <ActivityIndicator color="#fff" />
          : <ButtonLabel className="text-white font-bold text-sm">Send report</ButtonLabel>}
      </TouchableOpacity>
      {!choice && (
        <Text className="mt-1 text-xs text-gray-500 text-center" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          Pick one option to send.
        </Text>
      )}
    </View>
  );
};

export const ParkingDetailsScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const route = useRoute<ParkingDetailsRouteProp>();
  const parkingId = route.params.parkingId;
  const minStayMinutes = useParkingStore((s) => s.minStayMinutes);
  const [parking] = useState<OsmParking | null>(() => recallParking(parkingId));
  const [serverInfo, setServerInfo] = useState<ResolvedFeeInfo | null>(null);
  // Sources, dates and confidence interest few drivers: closed at first.
  const [dataOpen, setDataOpen] = useState(false);
  const [history, setHistory] = useState<StatusHistoryEntryDto[]>([]);
  const fromServer = parking?.dataSource === 'backend' && freeParkApi.configured;
  const [loadState, setLoadState] = useState<{ loading: boolean; error: string | null }>(
    () => ({ loading: fromServer, error: null }),
  );
  // Evaluate "now" as of opening the screen (stable across re-renders).
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (!fromServer) return;
    const controller = new AbortController();
    freeParkApi.getParking(parkingId, controller.signal)
      .then((detail) => {
        setServerInfo(detail.parking.fee);
        setHistory(detail.history);
        setLoadState({ loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        setLoadState({ loading: false, error: `${describeApiError(error)} Showing the data loaded earlier.` });
      });
    return () => controller.abort();
  }, [fromServer, parkingId]);

  const evaluated = useMemo(() => {
    if (!parking) return null;
    const subject = serverInfo ? { ...parking, fee: serverInfo } : parking;
    return evaluateParking(subject, { arrivalMs: now, minStayMinutes, nowMs: now });
  }, [parking, serverInfo, minStayMinutes, now]);

  if (!parking || !evaluated) {
    return (
      <View className="flex-1 items-center justify-center bg-white px-8">
        <Text className="text-gray-600 text-base text-center" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          This parking is no longer loaded. Go back and search the area again.
        </Text>
      </View>
    );
  }

  const { info, evaluation } = evaluated;
  // A confirmation that has expired is shown like "not verified", never as verified free.
  const expired = confirmationExpired(info, evaluation);
  const toneKey = expired && info.access !== 'customers' ? 'likely' : toneForInfo(info);
  const tone = TONE_STYLES[toneKey];
  const explanation: Pick<ToneExplanation, 'text' | 'caution'> = toneKey === 'likely' && expired
    ? { text: EXPIRED_CONFIRMATION_EXPLANATION }
    : TONE_EXPLANATIONS[toneKey];
  const osmId = osmElementIdOf(parking);
  const osmUrl = osmId ? osmElementUrl(osmId) : null;

  // Same wording as the destination sheet on the map.
  const verdict = verdictLine(evaluation, info.access);
  const reliability = `Confidence ${Math.round(info.confidence * 100)}% · ${info.verified ? 'verified' : 'not verified'}`
    + (info.stale ? ' · data out of date' : '');
  const maxStay = describeMaxStay(info.maxStay);
  const access = describeAccess(info.access);
  const feeLines = describeFeeRule(info.feeRule);
  const hasRules = feeLines.length > 0 || !!info.priceText || !!maxStay || info.requiresDisc || !!access
    || !!info.openingHours || info.capacity !== null || evaluation.reasons.length > 0;

  return (
    <ScrollView className="flex-1 bg-white">
      <View
        className="px-4 pt-6"
        style={{
          width: '100%', maxWidth: MAX_READING_WIDTH, alignSelf: 'center',
          paddingBottom: insets.bottom + BOTTOM_PADDING,
        }}
      >
        {/* 1. Header */}
        <View className="flex-row items-start justify-between mb-3">
          <Text className="text-xl font-bold text-gray-900 flex-1 mr-3 leading-7" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {parkingDisplayName(parking)}
          </Text>
          <View className="rounded-full px-3 py-1 mt-1" style={{ backgroundColor: tone.badgeBg, maxWidth: '45%' }}>
            <ButtonLabel className="text-xs font-semibold" style={{ color: tone.badgeText }} fit numberOfLines={2}>
              {tone.label}
            </ButtonLabel>
          </View>
        </View>

        {/* 2. The answer */}
        <View className="rounded-[18px] p-4" style={{ backgroundColor: tone.badgeBg }}>
          <Text
            className="text-xs font-extrabold uppercase tracking-wide"
            style={{ color: tone.badgeText }}
            maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}
          >
            Can I park here for free?
          </Text>
          <Text className="mt-1 text-[20px] font-extrabold text-gray-900" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {verdict}
          </Text>
          <Text className="mt-1 text-sm text-gray-800" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {explanation.caution ? `${explanation.text} ${explanation.caution}` : explanation.text}
          </Text>
        </View>

        {loadState.loading && (
          <View className="flex-row items-center gap-2 mt-3">
            <ActivityIndicator size="small" />
            <Text className="text-xs text-gray-500" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              Updating from the FreePark server…
            </Text>
          </View>
        )}
        {loadState.error && (
          <Text className="text-xs text-amber-700 mt-3" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{loadState.error}</Text>
        )}

        {/* 3. Warnings */}
        {needsSignCheck(info, evaluation) && (
          <View className="mt-4 rounded-2xl bg-amber-50 px-4 py-3 flex-row gap-2">
            <AppIcon name="warning-outline" size={18} color="#B45309" />
            <Text className="flex-1 text-sm text-amber-800" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              Check the signs on site. Road signs always take precedence over this app.
            </Text>
          </View>
        )}
        <View className="mt-3 flex-row gap-2 px-1">
          <AppIcon name="information-circle-outline" size={18} color="#475569" />
          <Text className="flex-1 text-xs text-slate-600" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            FreePark shows where parking exists. It does not know whether a space is free right now.
          </Text>
        </View>

        {/* 4. Rules */}
        <Section title="When is it paid?">
          {!hasRules && (
            <InfoRow icon="document-text-outline" label="Fee" value="No fee rules are known for this parking." />
          )}
          {feeLines.map((line) => (
            // "Free." alone would mislead: here it is free for customers only.
            <InfoRow
              key={line}
              icon="cash-outline"
              label={info.access === 'customers' ? 'Fee for customers' : 'Fee'}
              value={line}
            />
          ))}
          {info.priceText && (
            <InfoRow icon="pricetag-outline" label="Price (as published by the source)" value={info.priceText} />
          )}
          {maxStay && <InfoRow icon="hourglass-outline" label="Maximum stay" value={maxStay} />}
          {info.requiresDisc && (
            <InfoRow icon="disc-outline" label="Parking disc" value="Required (disco horario)" />
          )}
          {access && <InfoRow icon="people-outline" label="Who can park" value={access} />}
          {info.openingHours && (
            <InfoRow icon="time-outline" label="Open hours" value={humanizeSchedule(info.openingHours)} />
          )}
          {info.capacity !== null && (
            <InfoRow icon="car-outline" label="Spaces (per source)" value={`${info.capacity} spaces`} />
          )}
          {evaluation.reasons.length > 0 && (
            <InfoRow
              icon="help-circle-outline"
              label={`For a ${formatStayLength(minStayMinutes)} stay starting now`}
              value={evaluation.reasons.join(' ')}
            />
          )}
        </Section>

        {/* 5. Everything about the data itself — closed until asked for */}
        <TouchableOpacity
          onPress={() => setDataOpen((open) => !open)}
          className="mt-5 flex-row items-center rounded-2xl bg-gray-50 px-4 py-2"
          style={{ minHeight: MIN_TAP_TARGET }}
          accessibilityRole="button"
          accessibilityState={{ expanded: dataOpen }}
        >
          <View className="flex-1 pr-2">
            <Text className="text-sm font-bold text-gray-800" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              Where this information comes from
            </Text>
            <Text className="text-xs text-gray-500 mt-0.5" numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              {sourceLine(info, now)}
            </Text>
          </View>
          <AppIcon name={dataOpen ? 'chevron-up' : 'chevron-down'} size={18} color="#64748B" />
        </TouchableOpacity>
        {dataOpen && (
          <>
            {/* Reliability */}
            <Section title="How sure are we?">
              <InfoRow icon="shield-half-outline" label="Reliability of this data" value={reliability} />
              {info.reasons.map((reason) => <InfoRow key={reason} icon="checkmark-outline" label="Why" value={reason} />)}
              {info.conflicts.map((conflict) => (
                <InfoRow key={conflict} icon="git-compare-outline" label="Sources disagree" value={conflict} />
              ))}
            </Section>

            {/* Freshness */}
            <Section title="How recent is this?">
              <InfoRow
                icon="shield-checkmark-outline"
                label="Last confirmed"
                value={ageWithDate(info.lastVerifiedAt, now) ?? 'Never confirmed'}
              />
              <InfoRow
                icon="refresh-outline"
                label="Last source update"
                value={ageWithDate(info.lastUpdatedAt, now) ?? 'Unknown'}
              />
              <InfoRow icon="calendar-outline" label="Next check due" value={dueWithDate(info.validUntil, now) ?? '—'} />
            </Section>

            {/* Sources */}
            <Section title="Sources">
              {info.sources.length === 0 && <InfoRow icon="alert-circle-outline" label="Source" value="No source data." />}
              {info.sources.map((source) => (
                <View key={`${source.sourceId}:${source.externalId}`} className="py-3 border-b border-gray-100">
                  <Text className="text-sm font-semibold text-gray-800" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    {source.sourceName}{source.stale ? ' (out of date)' : ''}
                  </Text>
                  <Text className="text-xs text-gray-700 mt-0.5" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    Says: {CLAIM_LABEL[source.claim]}
                  </Text>
                  {source.evidence.slice(0, 4).map((line) => (
                    <Text key={line} className="text-xs text-gray-600 mt-0.5" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                      • {line}
                    </Text>
                  ))}
                  <Text className="text-xs text-gray-500 mt-1" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    Fetched {formatDate(source.fetchedAt)}
                    {source.observedAt ? ` · changed ${formatDate(source.observedAt)}` : ''}
                    {source.surveyedAt ? ` · surveyed ${formatDate(source.surveyedAt)}` : ''}
                  </Text>
                  {(source.attribution || source.license) && (
                    <Text className="text-xs text-gray-500" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                      {[source.attribution, source.license].filter(Boolean).join(' · ')}
                    </Text>
                  )}
                  {source.url && (
                    <TouchableOpacity
                      onPress={() => { void Linking.openURL(source.url!); }}
                      accessibilityRole="link"
                      className="justify-center"
                      style={{ minHeight: MIN_TAP_TARGET }}
                    >
                      <Text className="text-xs text-blue-600" numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                        {/openstreetmap\.org/.test(source.url) ? 'Open in OpenStreetMap' : source.url}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </Section>

            {/* History */}
            {history.length > 0 && (
              <Section title="Changes over time">
                {history.map((entry) => (
                  <InfoRow
                    key={`${entry.changedAt}-${entry.newStatus}`}
                    icon="git-commit-outline"
                    label={`${formatDate(entry.changedAt)} · ${entry.actor}`}
                    value={`${statusChangeText(entry.oldStatus, entry.newStatus)}. ${entry.reason}`}
                  />
                ))}
              </Section>
            )}
          </>
        )}

        {/* 6. Report */}
        <Section title="Report a mistake">
          {fromServer ? (
            <ReportForm parkingId={parking.id} />
          ) : (
            <View className="py-3">
              <Text className="text-sm text-gray-600" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {freeParkApi.configured
                  ? 'This parking comes straight from OpenStreetMap, so reports are not available for it.'
                  : 'Reports need the FreePark server, which is not configured in this build.'}
                {osmUrl ? ' You can correct the data in OpenStreetMap:' : ''}
              </Text>
              {osmUrl && (
                <TouchableOpacity
                  onPress={() => { void Linking.openURL(osmUrl); }}
                  accessibilityRole="link"
                  className="justify-center"
                  style={{ minHeight: MIN_TAP_TARGET }}
                >
                  <Text className="text-sm text-blue-600" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>Open in OpenStreetMap</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </Section>

        <Text className="text-xs text-gray-500 mt-6" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          Map data © OpenStreetMap contributors (ODbL). Official data: as credited above.
        </Text>
      </View>
    </ScrollView>
  );
};
