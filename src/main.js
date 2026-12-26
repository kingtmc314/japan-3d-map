import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { GeoJsonLayer, PathLayer, PolygonLayer, ColumnLayer } from '@deck.gl/layers';
import { HexagonLayer } from '@deck.gl/aggregation-layers';
import { geoContains } from 'd3-geo';

const $ = (id) => document.getElementById(id);
const OFM = (n) => `https://tiles.openfreemap.org/styles/${n}`;
const SAT = {
  version: 8,
  sources: { sat: { type: 'raster', tileSize: 256, maxzoom: 19, attribution: 'Esri World Imagery',
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'] } },
  layers: [{ id: 'sat', type: 'raster', source: 'sat' }],
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'
};
const styleOf = (k) => (k === 'satellite' ? SAT : OFM(k));
const VIEWS = {
  japan: { center: [137.5, 37], zoom: 4.6, pitch: 55, bearing: 0 },
  tokyo: { center: [139.76, 35.68], zoom: 10.5, pitch: 65, bearing: 20 },
  fuji: { center: [138.73, 35.36], zoom: 10, pitch: 72, bearing: -30 },
  alps: { center: [137.65, 36.3], zoom: 8.6, pitch: 70, bearing: 40 },
  osaka: { center: [135.5, 34.69], zoom: 10.5, pitch: 65, bearing: -20 }
};

const MODES = {
  extrude: '縣別 3D 柱狀',
  flat: '平面著色',
  terrain: '純地形',
  hex: '車站 3D 密度'
};
const METRICS = {
  p30_5l: { label: '30 年內震度 5 強以上機率 (%)', get: (p) => p.p30_5l, max: 100, scale: 6000, ramp: 'warm' },
  p30_6l: { label: '30 年內震度 6 弱以上機率 (%)', get: (p) => p.p30_6l, max: 60, scale: 12000, ramp: 'warm' },
  arv: { label: '地表增幅率 ARV', get: (p) => p.arv, max: 2.2, scale: 250000, ramp: 'warm' },
  soft: { label: '地盤軟弱度 (400−AVS30)', get: (p) => Math.max(0, 400 - p.avs30), max: 250, scale: 2000, ramp: 'warm' },
  stations: { label: '鐵道車站數', get: (p) => p.stationCount, max: 1000, scale: 600, ramp: 'cool' },
  area: { label: '車站密度 (站/千 km²)', get: (p) => p.density, max: 120, scale: 4500, ramp: 'cool' }
};
const RAMPS = {
  warm: [[255, 247, 188], [254, 196, 79], [244, 109, 67], [165, 0, 38]],
  cool: [[237, 248, 177], [127, 205, 187], [44, 127, 184], [37, 52, 148]]
};
function color(t, ramp, a = 230) {
  t = Math.max(0, Math.min(1, t)); const r = RAMPS[ramp]; const x = t * (r.length - 1); const i = Math.min(r.length - 2, Math.floor(x)); const f = x - i;
  return [0, 1, 2].map((k) => Math.round(r[i][k] + (r[i + 1][k] - r[i][k]) * f)).concat(a);
}
const RANK_COLOR = { S: [220, 38, 38], A: [249, 115, 22], Z: [250, 204, 21], X: [148, 163, 184] };

const state = { mode: 'extrude', metric: 'p30_5l', scale: 1, basemap: 'liberty', rot: null };
let prefs, seismic, stations;

const map = new maplibregl.Map({
  container: 'map', style: styleOf(state.basemap), ...VIEWS.japan, maxPitch: 85, canvasContextAttributes: { antialias: true }
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
map.addControl(new maplibregl.ScaleControl(), 'bottom-right');
const overlay = new MapboxOverlay({ interleaved: false, layers: [], getTooltip: tooltip });
map.addControl(overlay);

function applyTerrain() {
  if (!map.getSource('terrain-dem')) {
    map.addSource('terrain-dem', { type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 15,
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], attribution: 'Mapzen/AWS Terrain Tiles' });
  }
  if ($('terrain').checked) map.setTerrain({ source: 'terrain-dem', exaggeration: +$('exag').value });
  else map.setTerrain(null);
  try { map.setProjection({ type: $('globe').checked ? 'globe' : 'mercator' }); } catch {}
}
map.on('style.load', applyTerrain);

function tooltip({ object, layer }) {
  if (!object) return null;
  const st = { style: { background: 'rgba(15,23,42,.95)', color: '#fff', fontSize: '12px', borderRadius: '6px', padding: '6px 10px' } };
  if (layer.id === 'pref') {
    const p = object.properties; const m = METRICS[state.metric];
    return { ...st, html: `<b>${p.nam_ja}</b> ${p.nam}<br/>${m.label}: ${(+m.get(p)).toFixed(1)}<br/>車站 ${p.stationCount} · 震度5強+ ${p.p30_5l}% · 6弱+ ${p.p30_6l}%<br/>地盤: ${p.jname || '-'}` };
  }
  if (layer.id === 'faults') return { ...st, html: `<b>${object.ja}</b><br/>等級 ${object.rank} · M${object.magMin}–${object.magMax} · 長 ${object.lenKm} km<br/>30年發生率最大 ${object.t30Max ?? '-'}%` };
  if (layer.id === 'sub') return { ...st, html: `<b>${object.zh}</b><br/>${object.mag} · 30年 ${object.prob30Zh}` };
  if (layer.id === 'stations') return { ...st, html: `<b>${object[0]}</b> ${object[6] || ''}` };
  return null;
}

function buildLayers() {
  if (!prefs) return [];
  const L = [];
  const m = METRICS[state.metric];
  const ex = state.mode === 'extrude';
  if (state.mode === 'extrude' || state.mode === 'flat') {
    L.push(new GeoJsonLayer({
      id: 'pref', data: prefs, pickable: true, extruded: ex, wireframe: false,
      getElevation: (f) => (m.get(f.properties) || 0) * m.scale / m.max * state.scale * (ex ? 25 : 0),
      getFillColor: (f) => color((m.get(f.properties) || 0) / m.max, m.ramp, ex ? 235 : 170),
      getLineColor: [255, 255, 255, 120], lineWidthMinPixels: 1, material: { ambient: 0.5, diffuse: 0.6, shininess: 24 },
      updateTriggers: { getElevation: [state.metric, state.scale, state.mode], getFillColor: [state.metric, state.mode] },
      transitions: { geometry: 600 }
    }));
  }
  if (state.mode === 'hex') {
    L.push(new HexagonLayer({
      id: 'hexes', data: stations, getPosition: (d) => [d[2], d[1]], radius: 8000, extruded: true, elevationScale: 600,
      elevationRange: [0, 1], coverage: 0.85, pickable: false, colorRange: RAMPS.cool.concat([[255, 140, 0]]).map((c) => [...c, 230]),
      material: { ambient: 0.6, diffuse: 0.6 }
    }));
  }
  if ($('ovSub').checked) {
    L.push(new PolygonLayer({
      id: 'sub', data: seismic.subductionZones, pickable: true, getPolygon: (d) => d.poly.map(([la, lo]) => [lo, la]),
      getFillColor: (d) => [220, 38, 38, 40 + d.prob30Num], getLineColor: [255, 80, 80, 255], lineWidthMinPixels: 2, stroked: true, filled: true
    }));
  }
  if ($('ovFaults').checked) {
    const paths = [];
    for (const f of seismic.activeFaults) for (const t of f.traces || []) paths.push({ ...f, path: t.map(([la, lo]) => [lo, la, 0]) });
    L.push(new PathLayer({
      id: 'faults', data: paths, pickable: true, getPath: (d) => d.path, getColor: (d) => [...(RANK_COLOR[d.rank] || [200, 200, 200]), 255],
      getWidth: (d) => (d.rank === 'S' ? 6 : d.rank === 'A' ? 4 : 2.5), widthUnits: 'pixels', capRounded: true, jointRounded: true,
      parameters: { depthTest: false }
    }));
  }
  if ($('ovStations').checked) {
    L.push(new ColumnLayer({
      id: 'stations', data: stations, pickable: true, getPosition: (d) => [d[2], d[1]], radius: 600, diskResolution: 6,
      getElevation: (d) => 3000, getFillColor: (d) => (d[3] && d[3].includes(1) ? [34, 211, 238, 230] : [250, 250, 250, 220]), extruded: true
    }));
  }
  return L;
}
function refresh() { overlay.setProps({ layers: buildLayers() }); legend(); }

function legend() {
  const m = METRICS[state.metric];
  if (state.mode === 'extrude' || state.mode === 'flat') {
    const g = [0, .33, .66, 1].map((t) => `rgb(${color(t, m.ramp).slice(0, 3)})`).join(',');
    $('legend').innerHTML = `<div>${m.label}</div><div class="bar" style="background:linear-gradient(90deg,${g})"></div><div style="display:flex;justify-content:space-between"><span>0</span><span>${m.max}+</span></div>`;
  } else $('legend').innerHTML = '';
  $('legend').innerHTML += ($('ovFaults').checked ? '<div>斷層等級：<span style="color:#dc2626">■S</span> <span style="color:#f97316">■A</span> <span style="color:#facc15">■Z</span> <span style="color:#94a3b8">■X</span></div>' : '');
  $('metricBox').style.display = state.mode === 'extrude' || state.mode === 'flat' ? '' : 'none';
}

// UI
for (const [k, v] of Object.entries(MODES)) {
  const b = document.createElement('button'); b.textContent = v; b.dataset.mode = k; if (k === state.mode) b.classList.add('active');
  b.onclick = () => { state.mode = k; document.querySelectorAll('#modes button').forEach((x) => x.classList.toggle('active', x === b));
    if (k === 'terrain') { $('terrain').checked = true; applyTerrain(); } refresh(); };
  $('modes').append(b);
}
for (const [k, v] of Object.entries(METRICS)) $('metric').append(new Option(v.label, k));
$('metric').onchange = (e) => { state.metric = e.target.value; refresh(); };
$('scale').oninput = (e) => { state.scale = +e.target.value; refresh(); };
$('basemap').onchange = (e) => map.setStyle(styleOf(e.target.value));
$('terrain').onchange = applyTerrain; $('exag').oninput = applyTerrain; $('globe').onchange = applyTerrain;
['ovFaults', 'ovSub', 'ovStations'].forEach((id) => ($(id).onchange = refresh));
document.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => map.flyTo({ ...VIEWS[b.dataset.view], duration: 2500, essential: true })));
$('reset').onclick = () => map.easeTo({ pitch: 55, bearing: 0 });
$('rotate').onclick = () => {
  if (state.rot) { cancelAnimationFrame(state.rot); state.rot = null; $('rotate').textContent = '自動旋轉 ▶'; return; }
  $('rotate').textContent = '停止 ■';
  const step = () => { map.setBearing(map.getBearing() + 0.15); state.rot = requestAnimationFrame(step); }; step();
};

// Data
const j = (u) => fetch(u).then((r) => r.json());
Promise.all([j('/data/jp-47-prefectures.geojson'), j('/data/jp-geo-seismic.json'), j('/data/jp-all-stations.json')]).then(([g, s, st]) => {
  prefs = g; seismic = s; stations = st.s;
  const bbox = g.features.map((f) => { let a = 180, b = -180, c = 90, d = -90; const walk = (x) => (typeof x[0] === 'number' ? (a = Math.min(a, x[0]), b = Math.max(b, x[0]), c = Math.min(c, x[1]), d = Math.max(d, x[1])) : x.forEach(walk)); walk(f.geometry.coordinates); return [a, c, b, d]; });
  for (const f of g.features) {
    Object.assign(f.properties, s.prefProb47[f.properties.id] || {}, { stationCount: 0 });
  }
  for (const d of stations) {
    for (let i = 0; i < g.features.length; i++) {
      const bb = bbox[i]; if (d[2] < bb[0] || d[2] > bb[2] || d[1] < bb[1] || d[1] > bb[3]) continue;
      if (geoContains(g.features[i], [d[2], d[1]])) { g.features[i].properties.stationCount++; break; }
    }
  }
  g.features.forEach((f, i) => { const [a, c, b, d] = bbox[i]; f.properties.density = f.properties.stationCount / Math.max(1, (b - a) * (d - c) * 9800 / 1000); });
  refresh();
});
legend();
