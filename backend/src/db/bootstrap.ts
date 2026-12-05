import { CITIES } from '../../../shared/cities';
import { SourceDescriptor } from '../sources/types';
import { Db } from './db';

/** Idempotently upsert reference data (cities, declared sources) from code. */
export async function bootstrapReferenceData(db: Db, descriptors: SourceDescriptor[]): Promise<void> {
  for (const city of CITIES) {
    await db.query(
      `INSERT INTO cities (id, name, country_code, time_zone, bbox)
       VALUES ($1, $2, $3, $4, ST_MakeEnvelope($5, $6, $7, $8, 4326))
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, country_code = EXCLUDED.country_code,
         time_zone = EXCLUDED.time_zone, bbox = EXCLUDED.bbox, updated_at = now()`,
      [city.id, city.name, city.countryCode, city.timeZone, city.bbox.west, city.bbox.south, city.bbox.east, city.bbox.north],
    );
  }
  for (const source of descriptors) {
    await db.query(
      `INSERT INTO data_sources (id, kind, name, license, attribution, url, terms_url, reliability,
         refresh_ttl_days, confirm_ttl_days, enabled, connection, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (id) DO UPDATE SET
         kind = EXCLUDED.kind, name = EXCLUDED.name, license = EXCLUDED.license,
         attribution = EXCLUDED.attribution, url = EXCLUDED.url, terms_url = EXCLUDED.terms_url,
         reliability = EXCLUDED.reliability, refresh_ttl_days = EXCLUDED.refresh_ttl_days,
         confirm_ttl_days = EXCLUDED.confirm_ttl_days, enabled = EXCLUDED.enabled,
         -- keep a runtime 'error' state set by the importer; otherwise reflect the declaration
         connection = CASE WHEN data_sources.connection = 'error' AND EXCLUDED.connection = 'connected'
                           THEN data_sources.connection ELSE EXCLUDED.connection END,
         note = EXCLUDED.note, updated_at = now()`,
      [
        source.id, source.kind, source.name, source.license, source.attribution, source.url, source.termsUrl,
        source.reliability, source.refreshTtlDays, source.confirmTtlDays,
        source.connection === 'connected', source.connection, source.note,
      ],
    );
  }
}
