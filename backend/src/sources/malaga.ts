import { FeatureInterpretation, GeoJsonSourceConfig } from './geojsonAdapter';

// ─── Ayuntamiento de Málaga open data (datosabiertos.malaga.eu) ───────────────
// Verified datasets (CKAN, licence CC BY-SA 4.0 per the portal's license_id):
//   • aparcamientos-en-rotacion   — municipal car parks with public ROTATION
//     spaces. "Plazas públicas a rotación" are pay-per-time public spaces, so
//     the dataset supports a PAID claim; it carries no tariffs and no hours.
//   • aparcamientos-para-residentes — car parks with spaces reserved for
//     residents (permit). Some also list rotation spaces.
// NOT available: a current geospatial dataset of SARE regulated street zones
// (only 2013 statistics exist) — declared as `unavailable` in the registry.
// The "Plazas Libres" figure in FINALIDAD is NOT used: it is a static text, not
// live occupancy, and FreePark never claims that a space is free right now.

const PORTAL = 'https://datosabiertos.malaga.eu';
const ATTRIBUTION = 'Ayuntamiento de Málaga — Portal de Datos Abiertos (datosabiertos.malaga.eu)';
const LICENSE = 'CC BY-SA 4.0';

/** "<li>262 Plazas Públicas a Rotación.\r\n<li>0 Plazas Libres." → plain text. */
export function stripHtml(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function rotationSpaces(text: string): number | null {
  const match = /(\d{1,5})\s*plazas\s+(?:p[úu]blicas\s+)?(?:a|en|de)\s+rotaci[óo]n/i.exec(text)
    ?? /n[ºo°]\s*plazas\s+(?:de\s+|en\s+)?rotaci[óo]n:?\s*(\d{1,5})/i.exec(text);
  return match ? Number(match[1]) : null;
}

/** "APARCAMIENTO EN ROTACION. ABONOS…" states rotation without a count. */
export function mentionsRotation(text: string): boolean {
  return /\brotaci[óo]n\b/i.test(text);
}

export function residentSpaces(text: string): number | null {
  const match = /(\d{1,5})\s*plazas\s+(?:para\s+|de\s+)?residentes/i.exec(text)
    ?? /n[ºo°]\s*plazas\s+(?:para\s+|de\s+)?residentes:?\s*(\d{1,5})/i.exec(text)
    ?? /residentes\s+(\d{1,5})\s*plazas/i.exec(text);
  return match ? Number(match[1]) : null;
}

/** The dataset's own wording, shown to users as evidence (bounded). */
function datasetText(text: string): string {
  return `Dataset text: "${text.length > 200 ? `${text.slice(0, 197)}…` : text}"`;
}

function idOf(properties: Record<string, unknown>): string | null {
  const id = properties.ID_EQUIPAMIENTO;
  return typeof id === 'number' || (typeof id === 'string' && id.trim() !== '') ? String(id) : null;
}

function nameOf(properties: Record<string, unknown>): string | null {
  return typeof properties.TOOLTIP === 'string' && properties.TOOLTIP.trim() !== '' ? properties.TOOLTIP.trim() : null;
}

export function interpretRotation(properties: Record<string, unknown>): FeatureInterpretation | { reject: string } {
  const id = idOf(properties);
  if (!id) return { reject: 'missing ID_EQUIPAMIENTO' };
  const text = stripHtml(properties.FINALIDAD);
  const rotation = rotationSpaces(text);
  if (rotation === 0 || (rotation === null && !mentionsRotation(text))) {
    return { reject: 'no public rotation spaces stated' };
  }
  return {
    externalId: id,
    name: nameOf(properties),
    address: null,
    kind: 'garage',
    claim: 'paid',
    access: 'public',
    capacity: rotation,
    evidence: [
      rotation !== null
        ? `Málaga open data: ${rotation} public rotation (pay-per-time) spaces`
        : 'Málaga open data: rotation (pay-per-time) car park',
      datasetText(text),
    ],
  };
}

export function interpretResidents(properties: Record<string, unknown>): FeatureInterpretation | { reject: string } {
  const id = idOf(properties);
  if (!id) return { reject: 'missing ID_EQUIPAMIENTO' };
  const text = stripHtml(properties.FINALIDAD);
  const residents = residentSpaces(text);
  const rotation = rotationSpaces(text);
  const hasRotation = (rotation !== null && rotation > 0) || (rotation === null && mentionsRotation(text));
  if (residents === null && !hasRotation && !/residentes/i.test(text)) return { reject: 'no space counts stated' };
  const evidence = [residents !== null
    ? `Málaga open data: ${residents} resident (permit) spaces`
    : 'Málaga open data: car park with resident (permit) spaces'];
  if (hasRotation) evidence.push(rotation !== null ? `${rotation} public rotation (pay-per-time) spaces` : 'also offers rotation (pay-per-time) spaces');
  evidence.push(datasetText(text));
  return {
    externalId: id,
    name: nameOf(properties),
    address: null,
    kind: 'garage',
    // Rotation spaces are paid; a residents-only car park says nothing about price.
    claim: hasRotation ? 'paid' : 'unknown',
    access: hasRotation ? 'public' : 'residents',
    capacity: hasRotation ? rotation : residents,
    evidence,
  };
}

export const MALAGA_ROTATION_SOURCE: GeoJsonSourceConfig = {
  id: 'malaga-aparcamientos-rotacion',
  kind: 'official',
  name: 'Ayuntamiento de Málaga — car parks with rotation spaces',
  cityId: 'malaga',
  dataUrl: `${PORTAL}/recursos/urbanismoEInfraestructura/equipamientos/da_aparcamientosRotacion-4326.geojson`,
  metadataUrl: `${PORTAL}/api/3/action/package_show?id=aparcamientos-en-rotacion`,
  datasetPageUrl: `${PORTAL}/dataset/aparcamientos-en-rotacion`,
  license: LICENSE,
  attribution: ATTRIBUTION,
  termsUrl: 'http://www.malaga.eu/portal/menu/varios/avisoLegal',
  reliability: 0.9,
  refreshTtlDays: 30,
  confirmTtlDays: 730,
  matchRadiusMeters: 80,
  note: 'Municipal car parks; "rotation" spaces are pay-per-time public spaces. No tariffs, hours or live occupancy in this dataset.',
  interpret: interpretRotation,
};

export const MALAGA_RESIDENTS_SOURCE: GeoJsonSourceConfig = {
  id: 'malaga-aparcamientos-residentes',
  kind: 'official',
  name: 'Ayuntamiento de Málaga — car parks with resident spaces',
  cityId: 'malaga',
  dataUrl: `${PORTAL}/recursos/urbanismoEInfraestructura/equipamientos/da_aparcamientosResidente-4326.geojson`,
  metadataUrl: `${PORTAL}/api/3/action/package_show?id=aparcamientos-para-residentes`,
  datasetPageUrl: `${PORTAL}/dataset/aparcamientos-para-residentes`,
  license: LICENSE,
  attribution: ATTRIBUTION,
  termsUrl: 'http://www.malaga.eu/portal/menu/varios/avisoLegal',
  reliability: 0.9,
  refreshTtlDays: 30,
  confirmTtlDays: 730,
  matchRadiusMeters: 80,
  note: 'Municipal car parks with resident (permit) spaces; some also offer paid rotation spaces.',
  interpret: interpretResidents,
};
