#!/usr/bin/env node
// Downloads named building outlines around campus from OpenStreetMap and
// writes src/data/buildings.json, which the app uses to say which building
// someone walked into when their GPS signal drops.
//
//   node scripts/fetch-buildings.mjs
//
// Buildings outside this box (or without a name) are looked up at runtime
// instead — see src/data/buildings.ts.

import { writeFileSync } from 'node:fs';

/** south, west, north, east — Notre Dame campus + Harters Heights. */
const BBOX = [41.688, -86.252, 41.712, -86.224];
const QUERY = `[out:json][timeout:50];way["building"]["name"](${BBOX.join(',')});out geom;`;
const SERVERS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

async function fetchWays() {
  for (const url of SERVERS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'PingCapstone/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(QUERY)}`,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()).elements;
    } catch (e) {
      console.warn(`${url}: ${e.message}`);
    }
  }
  throw new Error('Every Overpass server failed — try again later.');
}

const round = (n) => Math.round(n * 1e6) / 1e6;
const ways = await fetchWays();
const buildings = ways
  .filter((w) => w.geometry?.length >= 3)
  .map((w) => ({ id: `osm-${w.id}`, name: w.tags.name, poly: w.geometry.map((p) => [round(p.lat), round(p.lon)]) }))
  .sort((a, b) => a.name.localeCompare(b.name));

writeFileSync(new URL('../src/data/buildings.json', import.meta.url), `${JSON.stringify(buildings)}\n`);
console.log(`Wrote ${buildings.length} buildings.`);
