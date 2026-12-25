#!/usr/bin/env python3
"""Build the bundled OpenStreetMap parking snapshot the app ships with.

Reads a Geofabrik ``.osm.pbf`` extract (e.g. europe/spain/andalucia) and writes
``data/osm/<city>-parking.json``: every parking inside the city's bbox WITH its
zone shape, in the element format of an Overpass ``out geom`` response, so the
app parses it with the same code as live data (parseOverpassData).

    pip install osmium
    curl -LO https://download.geofabrik.de/europe/spain/andalucia-latest.osm.pbf
    python scripts/build_parking_snapshot.py andalucia-latest.osm.pbf --city malaga

The selection mirrors buildOverpassQuery() in services/overpassService.ts —
keep both in step. The city bbox is read from shared/cities.ts.
Data: (c) OpenStreetMap contributors, ODbL 1.0 — the file keeps that notice.
"""
import argparse
import json
import os
import re
import sys

import osmium

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STREET_PARKING_VALUES = {'yes', 'lane', 'street_side', 'on_kerb', 'half_on_kerb', 'shoulder'}
# Street-parking ways are roads: keep only the tags the parking rules read.
ROAD_TAG_KEEP = re.compile(r'^(name(:.*)?|highway|oneway|access|fee|maxstay|opening_hours|parking(:.*)?|check_date(:.*)?)$')
COORD_DECIMALS = 6


def city_bbox(city_id):
    source = open(os.path.join(ROOT, 'shared', 'cities.ts'), encoding='utf-8').read()
    match = re.search(
        r"id:\s*'" + re.escape(city_id) + r"'.*?bbox:\s*\{\s*south:\s*([-\d.]+),\s*west:\s*([-\d.]+),"
        r"\s*north:\s*([-\d.]+),\s*east:\s*([-\d.]+)\s*\}",
        source, re.S)
    if not match:
        sys.exit(f'city {city_id!r} not found in shared/cities.ts')
    south, west, north, east = (float(v) for v in match.groups())
    return {'south': south, 'west': west, 'north': north, 'east': east}


def node_selected(tags):
    return tags.get('amenity') == 'parking' or tags.get('parking') in ('street_side', 'lane')


def entrance_selected(tags):
    # Kept for the app's shared rule (shared/osm/entrances.ts), which decides
    # which entrances stand for a public garage. Private doors are left out.
    return tags.get('amenity') == 'parking_entrance' and not any(
        tags.get(key) in ('no', 'private') for key in ('access', 'vehicle', 'motor_vehicle'))


def way_selected(tags):
    if node_selected(tags):
        return True
    return 'highway' in tags and any(
        tags.get('parking:' + side) in STREET_PARKING_VALUES for side in ('left', 'right', 'both'))


def inside(bbox, lat, lon):
    return bbox['south'] <= lat <= bbox['north'] and bbox['west'] <= lon <= bbox['east']


def point(lat, lon):
    return {'lat': round(lat, COORD_DECIMALS), 'lon': round(lon, COORD_DECIMALS)}


def way_geometry(way):
    return [point(n.location.lat, n.location.lon) for n in way.nodes if n.location.valid()]


def kept_tags(tags):
    tags = {t.k: t.v for t in tags}
    if 'highway' in tags and tags.get('amenity') != 'parking':
        return {k: v for k, v in tags.items() if ROAD_TAG_KEEP.match(k)}
    return tags


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('extract', help='Geofabrik .osm.pbf extract that contains the city')
    parser.add_argument('--city', default='malaga')
    args = parser.parse_args()
    bbox = city_bbox(args.city)

    header = osmium.io.Reader(args.extract, osmium.osm.NODE).header()
    data_time = header.get('osmosis_replication_timestamp', '')
    if not data_time:
        sys.exit('extract has no replication timestamp — cannot date the data honestly')

    # Pass 1: parking multipolygons and the ways that form their outer rings.
    relations = []
    member_ways = set()
    for rel in osmium.FileProcessor(args.extract, osmium.osm.RELATION).with_filter(osmium.filter.KeyFilter('amenity')):
        if rel.tags.get('amenity') != 'parking':
            continue
        outers = [m.ref for m in rel.members if m.type == 'w' and m.role == 'outer']
        if outers:
            relations.append({'id': rel.id, 'tags': kept_tags(rel.tags), 'outers': outers})
            member_ways.update(outers)

    # Pass 2: parking nodes and ways (with node locations for way shapes).
    elements = []
    for obj in (osmium.FileProcessor(args.extract, osmium.osm.NODE | osmium.osm.WAY)
                .with_locations()
                .with_filter(osmium.filter.KeyFilter('amenity', 'parking', 'highway'))):
        if obj.is_node():
            if (node_selected(obj.tags) or entrance_selected(obj.tags)) and obj.location.valid() and inside(bbox, obj.location.lat, obj.location.lon):
                elements.append({'type': 'node', 'id': obj.id, **point(obj.location.lat, obj.location.lon),
                                 'tags': kept_tags(obj.tags)})
        elif obj.is_way() and way_selected(obj.tags):
            geometry = way_geometry(obj)
            if len(geometry) >= 2 and any(inside(bbox, p['lat'], p['lon']) for p in geometry):
                elements.append({'type': 'way', 'id': obj.id, 'tags': kept_tags(obj.tags), 'geometry': geometry})

    # Pass 3: shapes of the (usually untagged) multipolygon member ways.
    member_geometry = {}
    if member_ways:
        for way in (osmium.FileProcessor(args.extract, osmium.osm.NODE | osmium.osm.WAY)
                    .with_locations()
                    .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
                    .with_filter(osmium.filter.IdFilter(member_ways))):
            member_geometry[way.id] = way_geometry(way)
    for rel in relations:
        members = [{'type': 'way', 'role': 'outer', 'geometry': member_geometry.get(ref, [])} for ref in rel['outers']]
        if any(inside(bbox, p['lat'], p['lon']) for m in members for p in m['geometry']):
            elements.append({'type': 'relation', 'id': rel['id'], 'tags': rel['tags'], 'members': members})

    out = os.path.join(ROOT, 'data', 'osm', f'{args.city}-parking.json')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    snapshot = {
        'version': 1,
        'city': args.city,
        # OSM database state of the extract (not the build time).
        'generatedAt': data_time.replace('\\:', ':'),
        'source': 'OpenStreetMap contributors (Geofabrik extract ' + os.path.basename(args.extract) + ')',
        'licence': 'ODbL-1.0 (c) OpenStreetMap contributors, openstreetmap.org/copyright',
        'tiles': [bbox],
        'elements': elements,
    }
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(snapshot, f, ensure_ascii=False, separators=(',', ':'))
    kinds = {}
    for e in elements:
        kinds[e['type']] = kinds.get(e['type'], 0) + 1
    print(f'wrote {out}: {len(elements)} parkings {kinds}, {os.path.getsize(out) // 1024} KB, OSM state {snapshot["generatedAt"]}')


if __name__ == '__main__':
    main()
