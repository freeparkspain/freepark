import { buildOsrmRouteUrl } from '../services/navigation/osrmApiService';

describe('buildOsrmRouteUrl', () => {
  it('requests detailed guidance and multiple route alternatives', () => {
    const url = buildOsrmRouteUrl(
      { baseUrl: 'https://router.example', requestTimeoutMs: 5_000 },
      { latitude: 36.72, longitude: -4.42 },
      { latitude: 36.73, longitude: -4.41 },
    );

    expect(url).toContain('/route/v1/driving/-4.42,36.72;-4.41,36.73');
    expect(url).toContain('overview=full');
    expect(url).toContain('steps=true');
    expect(url).toContain('alternatives=3');
  });
});

describe('buildOsrmRouteUrl — origin heading', () => {
  const cfg = { baseUrl: 'https://router.example', requestTimeoutMs: 5_000 };
  const a = { latitude: 36.72, longitude: -4.42 };
  const b = { latitude: 36.73, longitude: -4.41 };

  it('constrains only the origin bearing, so the route starts the way the car drives', () => {
    const url = buildOsrmRouteUrl(cfg, a, b, { originHeadingDegrees: 271.6 });
    expect(url).toContain('&bearings=272,60;');
    expect(url.endsWith(';')).toBe(true); // empty = no constraint on the destination
  });

  it('adds nothing without a heading', () => {
    expect(buildOsrmRouteUrl(cfg, a, b, { originHeadingDegrees: null })).not.toContain('bearings');
    expect(buildOsrmRouteUrl(cfg, a, b)).not.toContain('bearings');
  });
});
