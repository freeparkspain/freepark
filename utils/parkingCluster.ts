import { OsmParking } from '../types/parking';

/** Identity of the IDs and positions represented by the spatial index. */
export function parkingClusterSignature(parkings: readonly OsmParking[]): string {
  return parkings
    .map(p => `${p.id.length}:${p.id}@${p.position.latitude},${p.position.longitude}`)
    .join('|');
}

export interface ClusterQueryResult<T> {
  /** Zoom at which the spatial index was queried. */
  zoom: number;
  /** Clusters + single parkings returned by that query. */
  items: T[];
}

export interface ClusterBudgetOptions {
  /** Normal clustering stops here; above it every parking is its own marker. */
  clusterMaxZoom: number;
  /** Highest zoom the index was built for (Supercluster `maxZoom`). */
  indexMaxZoom: number;
  /** Maximum markers (clusters + parkings) to mount at once. */
  budget: number;
}

/**
 * Query a Supercluster-like index for a (rounded) view zoom within a marker
 * budget.
 *
 * - At/below `clusterMaxZoom`: the view zoom itself (normal clustering).
 * - Above it: every parking individually (a query beyond `indexMaxZoom`
 *   returns raw points) — unless that exceeds the budget. Then the FINEST
 *   clustering that fits is used (highest zoom first, down to the view zoom),
 *   so only markers that would overlap merge into a counted cluster instead of
 *   parkings being silently dropped.
 *
 * `queryAt` runs at most `indexMaxZoom - clusterMaxZoom + 1` times (each is a
 * spatial-index lookup, < 1 ms) and only in dense views.
 */
export function queryClustersWithinBudget<T>(
  viewZoom: number,
  queryAt: (zoom: number) => T[],
  options: ClusterBudgetOptions,
): ClusterQueryResult<T> {
  const { clusterMaxZoom, indexMaxZoom, budget } = options;
  if (viewZoom <= clusterMaxZoom) return { zoom: viewZoom, items: queryAt(viewZoom) };

  const individualZoom = indexMaxZoom + 1;
  let result: ClusterQueryResult<T> = { zoom: individualZoom, items: queryAt(individualZoom) };
  if (result.items.length <= budget) return result;

  const coarsest = Math.min(viewZoom, indexMaxZoom);
  for (let zoom = indexMaxZoom; zoom >= coarsest; zoom -= 1) {
    result = { zoom, items: queryAt(zoom) };
    if (result.items.length <= budget) return result;
  }
  return result;
}
