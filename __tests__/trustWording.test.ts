import * as fs from 'fs';
import * as path from 'path';
import { ResolvedFeeInfo } from '../shared/parking/model';
import { ArrivalEvaluation } from '../shared/parking/eligibility';
import { confirmationExpired, needsSignCheck } from '../utils/parkingFee';
import { requestedTierText } from '../utils/tierLabel';
import { EXPIRED_CONFIRMATION_EXPLANATION, FREE_WITH_UNVERIFIED_SHORT_LABEL, TONE_EXPLANATIONS } from '../constants/feeTheme';

function info(extra: Partial<ResolvedFeeInfo>): ResolvedFeeInfo {
  return {
    status: 'confirmed_free',
    confidence: 0.9,
    verified: true,
    feeRule: null,
    maxStay: null,
    access: 'public',
    openingHours: null,
    requiresDisc: false,
    capacity: null,
    priceText: null,
    reasons: [],
    conflicts: [],
    lastVerifiedAt: null,
    lastUpdatedAt: null,
    validUntil: null,
    stale: false,
    sources: [],
    ...extra,
  };
}

function evaluation(extra: Partial<ArrivalEvaluation>): ArrivalEvaluation {
  return {
    verdict: 'free', verified: true, freeUntilMs: null, freeFromMs: null, maxStayMinutes: null, reasons: [], ...extra,
  };
}

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

describe('expired confirmation (confirmed_free, but the evaluation is no longer verified)', () => {
  const confirmed = info({});
  const expired = evaluation({ verified: false });

  it('asks for a sign check on the map sheet and the details screen', () => {
    expect(needsSignCheck(confirmed)).toBe(false);
    expect(needsSignCheck(confirmed, evaluation({}))).toBe(false);
    expect(needsSignCheck(confirmed, expired)).toBe(true);
    expect(needsSignCheck(confirmed, evaluation({ verdict: 'free_limited', verified: false }))).toBe(true);
    // A paid verdict is not a "free" claim: no extra warning from the evaluation.
    expect(needsSignCheck(confirmed, evaluation({ verdict: 'paid', verified: false }))).toBe(false);
  });

  it('is shown like "not verified", with its own explanation', () => {
    expect(confirmationExpired(confirmed, expired)).toBe(true);
    expect(confirmationExpired(confirmed, evaluation({}))).toBe(false);
    expect(confirmationExpired(info({ status: 'likely_free', verified: false }), expired)).toBe(false);
    expect(EXPIRED_CONFIRMATION_EXPLANATION).toMatch(/expired/);
    expect(EXPIRED_CONFIRMATION_EXPLANATION).toMatch(/Check the signs/);
    expect(read('screens/ParkingDetailsScreen.tsx')).toMatch(/needsSignCheck\(info, evaluation\)/);
    expect(read('screens/MapScreen.tsx')).toMatch(/needsSignCheck\(info, evaluation\)/);
  });
});

describe('trip card "matches your filter" tier names the real fee status', () => {
  it('adds "check the signs" to anything not verified free', () => {
    expect(requestedTierText('unknown')).toBe('Fee unknown — check the signs');
    expect(requestedTierText('needs_review')).toBe('Needs review — check the signs');
    expect(requestedTierText('likely_free')).toBe('Free · unverified — check the signs');
    expect(requestedTierText('paid')).toBe('Paid');
    expect(requestedTierText('confirmed_free')).toBe('Free · verified');
  });
});

describe('trust wording', () => {
  it('explains what verified / unverified free mean', () => {
    expect(TONE_EXPLANATIONS.likely.text).toBe('One source says free; nobody has confirmed it. Check the signs.');
    expect(TONE_EXPLANATIONS.free.text)
      .toBe('An official source, a recent survey, a moderator or several user reports confirm it.');
  });

  it('the report form says what a report can change', () => {
    expect(read('screens/ParkingDetailsScreen.tsx'))
      .toMatch(/A moderator checks reports before they can change the fee status\. Several reports that disagree mark it for review\./);
  });

  it('the filter pill says when unverified free parkings are included', () => {
    expect(FREE_WITH_UNVERIFIED_SHORT_LABEL).toBe('Free + unverified');
    const source = read('components/FilterToggle.tsx');
    expect(source).toMatch(/FREE_WITH_UNVERIFIED_SHORT_LABEL/);
    expect(source).toMatch(/including unverified/);
  });

  it('status badges wrap to two lines instead of being cut', () => {
    expect(read('components/RouteBottomSheet.tsx')).toMatch(/parkingBadgeText[^>]*fit numberOfLines=\{2\}/);
    expect(read('components/ParkingFocusCard.tsx')).toMatch(/statusText[^>]*fit numberOfLines=\{2\}/);
    expect(read('screens/ParkingDetailsScreen.tsx')).toMatch(/tone\.badgeText \}\} fit numberOfLines=\{2\}/);
  });
});
