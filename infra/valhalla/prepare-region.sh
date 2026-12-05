#!/usr/bin/env sh
# Prepare road data for the self-hosted Valhalla container.
#
#   ./infra/valhalla/prepare-region.sh                 # Andalucía (~195 MB)
#   REGION_URL=https://download.geofabrik.de/europe/spain-latest.osm.pbf ./infra/valhalla/prepare-region.sh
#   CLIP_BBOX=-5.1,36.3,-3.7,37.3 ./infra/valhalla/prepare-region.sh   # Málaga province only (needs osmium-tool)
#
# The container (docker-compose service `valhalla`) builds routing tiles from
# every *.osm.pbf in infra/valhalla/custom_files on first start. Re-run this
# script and restart the container with force_rebuild=True to update the graph.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$HERE/custom_files"
REGION_URL=${REGION_URL:-https://download.geofabrik.de/europe/spain/andalucia-latest.osm.pbf}
CLIP_BBOX=${CLIP_BBOX:-}

mkdir -p "$OUT"
NAME=$(basename "$REGION_URL")
TMP="$OUT/$NAME.download"

echo "Downloading $REGION_URL …"
curl -fL --retry 3 --retry-delay 10 -o "$TMP" "$REGION_URL"
# Geofabrik publishes an .md5 next to every extract.
if curl -fsL "$REGION_URL.md5" -o "$TMP.md5"; then
  EXPECTED=$(cut -d' ' -f1 "$TMP.md5")
  ACTUAL=$( (md5sum "$TMP" 2>/dev/null || md5 -r "$TMP") | cut -d' ' -f1)
  if [ "$EXPECTED" != "$ACTUAL" ]; then
    echo "Checksum mismatch for $NAME (expected $EXPECTED, got $ACTUAL)" >&2
    exit 1
  fi
  echo "Checksum OK."
  rm -f "$TMP.md5"
fi

# Only one PBF should be present, or Valhalla builds all of them.
find "$OUT" -maxdepth 1 -name '*.osm.pbf' -delete

if [ -n "$CLIP_BBOX" ]; then
  command -v osmium >/dev/null 2>&1 || { echo "CLIP_BBOX needs osmium-tool (https://osmcode.org/osmium-tool/)" >&2; exit 1; }
  echo "Clipping to $CLIP_BBOX …"
  osmium extract --bbox "$CLIP_BBOX" --strategy complete_ways "$TMP" -o "$OUT/region.osm.pbf" --overwrite
  rm -f "$TMP"
else
  mv "$TMP" "$OUT/region.osm.pbf"
fi

ls -lh "$OUT"/region.osm.pbf
echo "Done. Start or restart Valhalla: docker compose --env-file infra/.env up -d valhalla"
echo "If tiles already exist, rebuild once with force_rebuild=True (see docs/ROUTING.md)."
