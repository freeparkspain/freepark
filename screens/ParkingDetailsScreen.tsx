import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, ActivityIndicator, Linking,
} from 'react-native';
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
import { TONE_STYLES, toneForStatus } from '../constants/feeTheme';
import { evaluateParking, needsSignCheck, osmElementIdOf, relativeAge, verdictLine } from '../utils/parkingFee';
import { parkingName } from '../utils/parking';
import { useParkingStore } from '../store/useParkingStore';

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
      <Text className="text-xs text-gray-400 uppercase tracking-wider mb-0.5">{label}</Text>
      <Text className="text-sm text-gray-800 font-medium leading-5">{value}</Text>
    </View>
  </View>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <View className="mt-5">
    <Text className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">{title}</Text>
    <View className="bg-gray-50 rounded-2xl px-4 pt-1 pb-2">{children}</View>
  </View>
);

const CLAIM_LABEL = { free: 'free', paid: 'paid', conditional: 'paid at some times', unknown: 'no fee information' } as const;

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toISOString().slice(0, 10);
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
        <Text className="flex-1 text-sm text-gray-700">{state.message}</Text>
      </View>
    );
  }

  return (
    <View className="py-2">
      <Text className="text-sm text-gray-600 mb-2">
        What do the signs say? Reports are checked by a moderator before they change anything.
      </Text>
      {REPORT_OPTIONS.map((option) => (
        <TouchableOpacity
          key={option.value}
          onPress={() => setChoice(option.value)}
          accessibilityRole="radio"
          accessibilityState={{ selected: choice === option.value }}
          className="flex-row items-center py-2"
        >
          <AppIcon
            name={choice === option.value ? 'radio-button-on' : 'radio-button-off'}
            size={20}
            color={choice === option.value ? '#007AFF' : '#94A3B8'}
          />
          <Text className="ml-2 text-sm text-gray-800">{option.label}</Text>
        </TouchableOpacity>
      ))}
      <TextInput
        value={comment}
        onChangeText={setComment}
        maxLength={500}
        multiline
        placeholder="Optional: e.g. sign reads 'Mon–Fri 9–14 pay, otherwise free'"
        className="mt-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800"
        style={{ minHeight: 64, textAlignVertical: 'top' }}
      />
      {state.kind === 'error' && <Text className="mt-2 text-sm text-red-700">{state.message}</Text>}
      <TouchableOpacity
        onPress={submit}
        disabled={!choice || state.kind === 'sending'}
        className={`mt-3 rounded-xl py-3 items-center ${choice ? 'bg-blue-500' : 'bg-gray-300'}`}
        accessibilityRole="button"
      >
        {state.kind === 'sending'
          ? <ActivityIndicator color="#fff" />
          : <Text className="text-white font-bold text-sm">Send report</Text>}
      </TouchableOpacity>
    </View>
  );
};

export const ParkingDetailsScreen: React.FC = () => {
  const route = useRoute<ParkingDetailsRouteProp>();
  const parkingId = route.params.parkingId;
  const minStayMinutes = useParkingStore((s) => s.minStayMinutes);
  const [parking] = useState<OsmParking | null>(() => recallParking(parkingId));
  const [serverInfo, setServerInfo] = useState<ResolvedFeeInfo | null>(null);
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
        <Text className="text-gray-600 text-base text-center">
          This parking is no longer loaded. Go back and search the area again.
        </Text>
      </View>
    );
  }

  const { info, evaluation } = evaluated;
  const tone = TONE_STYLES[toneForStatus(info.status)];
  const osmId = osmElementIdOf(parking);
  const osmUrl = osmId ? osmElementUrl(osmId) : null;

  const verdict = verdictLine(evaluation);

  const conditions = [
    ...describeFeeRule(info.feeRule),
    describeMaxStay(info.maxStay),
    info.requiresDisc ? 'Parking disc (disco horario) required' : null,
    describeAccess(info.access),
  ].filter((line): line is string => Boolean(line));

  return (
    <ScrollView className="flex-1 bg-white">
      <View className="px-4 pt-6 pb-10">
        {/* Header */}
        <View className="flex-row items-start justify-between mb-2">
          <Text className="text-xl font-bold text-gray-900 flex-1 mr-3 leading-7">
            {parkingName(parking)}
          </Text>
          <View className="rounded-full px-3 py-1 mt-1" style={{ backgroundColor: tone.badgeBg }}>
            <Text className="text-xs font-semibold" style={{ color: tone.badgeText }}>{tone.label}</Text>
          </View>
        </View>
        <Text className="text-base font-semibold text-gray-800">{verdict}</Text>
        <Text className="text-xs text-gray-500 mt-1">
          Confidence {Math.round(info.confidence * 100)}% · {info.verified ? 'verified' : 'not verified'}
          {info.stale ? ' · data out of date' : ''}
        </Text>

        {loadState.loading && (
          <View className="flex-row items-center gap-2 mt-3">
            <ActivityIndicator size="small" />
            <Text className="text-xs text-gray-500">Updating from the FreePark server…</Text>
          </View>
        )}
        {loadState.error && <Text className="text-xs text-amber-700 mt-3">{loadState.error}</Text>}

        {needsSignCheck(info) && (
          <View className="mt-4 rounded-2xl bg-amber-50 px-4 py-3 flex-row gap-2">
            <AppIcon name="warning-outline" size={18} color="#B45309" />
            <Text className="flex-1 text-sm text-amber-800">
              Check the signs on site. Road signs always take precedence over this app.
            </Text>
          </View>
        )}
        <View className="mt-3 rounded-2xl bg-slate-50 px-4 py-3 flex-row gap-2">
          <AppIcon name="information-circle-outline" size={18} color="#475569" />
          <Text className="flex-1 text-xs text-slate-600">
            FreePark shows where parking exists — it does not know whether a space is free right now.
          </Text>
        </View>

        <Section title="Rules">
          {conditions.map((line) => <InfoRow key={line} icon="document-text-outline" label="Condition" value={line} />)}
          {info.openingHours && <InfoRow icon="time-outline" label="Opening hours" value={humanizeSchedule(info.openingHours)} />}
          {info.capacity !== null && <InfoRow icon="car-outline" label="Capacity" value={`${info.capacity} spaces (according to the source)`} />}
          {info.priceText && <InfoRow icon="pricetag-outline" label="Price as published by the source" value={info.priceText} />}
          {evaluation.reasons.length > 0 && <InfoRow icon="help-circle-outline" label="For your arrival" value={evaluation.reasons.join(' ')} />}
        </Section>

        {(info.reasons.length > 0 || info.conflicts.length > 0) && (
          <Section title="Why this status">
            {info.reasons.map((reason) => <InfoRow key={reason} icon="checkmark-outline" label="Reason" value={reason} />)}
            {info.conflicts.map((conflict) => <InfoRow key={conflict} icon="git-compare-outline" label="Conflict" value={conflict} />)}
          </Section>
        )}

        <Section title="Freshness">
          <InfoRow icon="shield-checkmark-outline" label="Last verified" value={info.lastVerifiedAt ? `${formatDate(info.lastVerifiedAt)} (${relativeAge(info.lastVerifiedAt)})` : 'Never verified'} />
          <InfoRow icon="refresh-outline" label="Last source update" value={info.lastUpdatedAt ? `${formatDate(info.lastUpdatedAt)} (${relativeAge(info.lastUpdatedAt)})` : 'Unknown'} />
          <InfoRow icon="hourglass-outline" label="Re-check due" value={info.validUntil ? formatDate(info.validUntil) : '—'} />
        </Section>

        <Section title="Sources">
          {info.sources.length === 0 && <InfoRow icon="alert-circle-outline" label="Source" value="No source data." />}
          {info.sources.map((source) => (
            <View key={`${source.sourceId}:${source.externalId}`} className="py-3 border-b border-gray-100">
              <Text className="text-sm font-semibold text-gray-800">
                {source.sourceName}{source.stale ? ' (out of date)' : ''}
              </Text>
              <Text className="text-xs text-gray-600 mt-0.5">Says: {CLAIM_LABEL[source.claim]}</Text>
              {source.evidence.slice(0, 4).map((line) => (
                <Text key={line} className="text-xs text-gray-500 mt-0.5">• {line}</Text>
              ))}
              <Text className="text-xs text-gray-400 mt-1">
                Fetched {formatDate(source.fetchedAt)}
                {source.observedAt ? ` · changed ${formatDate(source.observedAt)}` : ''}
                {source.surveyedAt ? ` · surveyed ${formatDate(source.surveyedAt)}` : ''}
              </Text>
              {(source.attribution || source.license) && (
                <Text className="text-xs text-gray-400">
                  {[source.attribution, source.license].filter(Boolean).join(' · ')}
                </Text>
              )}
              {source.url && (
                <TouchableOpacity onPress={() => { void Linking.openURL(source.url!); }} accessibilityRole="link">
                  <Text className="text-xs text-blue-600 mt-1" numberOfLines={1}>{source.url}</Text>
                </TouchableOpacity>
              )}
            </View>
          ))}
        </Section>

        {history.length > 0 && (
          <Section title="Status history">
            {history.map((entry) => (
              <InfoRow
                key={`${entry.changedAt}-${entry.newStatus}`}
                icon="git-commit-outline"
                label={`${formatDate(entry.changedAt)} · ${entry.actor}`}
                value={`${entry.oldStatus ?? 'new'} → ${entry.newStatus}. ${entry.reason}`}
              />
            ))}
          </Section>
        )}

        <Section title="Is this wrong?">
          {fromServer ? (
            <ReportForm parkingId={parking.id} />
          ) : (
            <View className="py-3">
              <Text className="text-sm text-gray-600">
                {freeParkApi.configured
                  ? 'This parking comes straight from OpenStreetMap, so reports are not available for it.'
                  : 'Reports need the FreePark server, which is not configured in this build.'}
                {osmUrl ? ' You can correct the data in OpenStreetMap:' : ''}
              </Text>
              {osmUrl && (
                <TouchableOpacity onPress={() => { void Linking.openURL(osmUrl); }} accessibilityRole="link">
                  <Text className="text-sm text-blue-600 mt-1">{osmUrl}</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </Section>

        <Text className="text-xs text-gray-400 mt-6">
          Map data © OpenStreetMap contributors (ODbL). Official data: as credited above.
        </Text>
      </View>
    </ScrollView>
  );
};
