/* A winter map of our own over OpenStreetMap data (tiles: openfreemap.org): snow on the ground and
   on every roof, frozen water, quiet roads. Two palettes: daylight, and the blue hour with lit windows. */
const DAY = {
  ground: '#eaf0f8', land: '#f4f7fc', wood: '#d3e2e6', park: '#dde9ee', field: '#edf2f9', water: '#b4d6ee', ice: '#d9ecf8',
  casing: '#c3cfe0', road: '#ffffff', main: '#dbe4f1', path: '#cbd6e6', rail: '#b9c5d8',
  wall: '#cfdbea', wall2: '#b9c9de', roof: '#ffffff', text: '#51607f', halo: '#ffffff', place: '#27345a', waterText: '#4d86ad',
  sky: '#bcd6f2', horizon: '#eef4fb', fog: '#eaf0f8',
};
const NIGHT = {
  ground: '#5d6d9b', land: '#6576a5', wood: '#4d6b8e', park: '#587398', field: '#6172a0', water: '#2c568c', ice: '#4a7ab0',
  casing: '#485785', road: '#8593bd', main: '#a5b0d1', path: '#7a88b3', rail: '#4c5a87',
  wall: '#6f7ba6', wall2: '#5a6793', roof: '#e6ecfa', text: '#eef2fd', halo: '#3d4b78', place: '#ffffff', waterText: '#bfe0fb',
  sky: '#0d1638', horizon: '#4a5b92', fog: '#5d6d9b',
};
export const palette = (night) => (night ? NIGHT : DAY);

const NAME = ['coalesce', ['get', 'name:uz'], ['get', 'name:latin'], ['get', 'name']];
const OSM = 'openmaptiles';
const w = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
const cls = (...c) => ['match', ['get', 'class'], c, true, false];
const poly = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
// A toy town: houses a little lower than life, towers cut short, so streets and people stay in sight.
const low = (v) => ['interpolate', ['linear'], v, 0, 0, 12, 9, 60, 22, 200, 34];
const HEIGHT = ['max', 3.5, low(['coalesce', ['get', 'render_height'], 6])];
const BASE = low(['coalesce', ['get', 'render_min_height'], 0]);

export function winterStyle(night) {
  const c = palette(night);
  const line = (id, filter, color, width, extra = {}) => ({
    id, type: 'line', source: OSM, 'source-layer': 'transportation', filter,
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': width, ...extra },
  });
  const minor = ['all', cls('minor', 'service', 'tertiary'), ['!=', ['get', 'brunnel'], 'tunnel']];
  const major = ['all', cls('motorway', 'trunk', 'primary', 'secondary'), ['!=', ['get', 'brunnel'], 'tunnel']];
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: { [OSM]: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    sky: {
      'sky-color': c.sky, 'horizon-color': c.horizon, 'fog-color': c.fog,
      'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.8, 'fog-ground-blend': 0.72, 'atmosphere-blend': 0,
    },
    light: { anchor: 'viewport', color: night ? '#e2e8ff' : '#ffffff', intensity: night ? 0.3 : 0.28, position: [1.3, 210, 35] },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': c.ground } },
      { id: 'homes', type: 'fill', source: OSM, 'source-layer': 'landuse', filter: cls('residential', 'suburb', 'neighbourhood'), paint: { 'fill-color': c.land } },
      { id: 'field', type: 'fill', source: OSM, 'source-layer': 'landcover', filter: cls('grass', 'farmland'), paint: { 'fill-color': c.field } },
      { id: 'park', type: 'fill', source: OSM, 'source-layer': 'park', filter: poly, paint: { 'fill-color': c.park } },
      { id: 'wood', type: 'fill', source: OSM, 'source-layer': 'landcover', filter: cls('wood'), paint: { 'fill-color': c.wood } },
      { id: 'water', type: 'fill', source: OSM, 'source-layer': 'water', paint: { 'fill-color': c.water } },
      { id: 'water-ice', type: 'line', source: OSM, 'source-layer': 'water', filter: poly, paint: { 'line-color': c.ice, 'line-width': w(12, 1, 17, 7), 'line-blur': w(12, 0, 17, 4) } },
      { id: 'river', type: 'line', source: OSM, 'source-layer': 'waterway', layout: { 'line-cap': 'round' }, paint: { 'line-color': c.water, 'line-width': w(11, 1, 16, 5, 19, 14) } },
      line('path', cls('path', 'track', 'pedestrian'), c.path, w(14, 0.6, 17, 2.2, 20, 7), { 'line-dasharray': [1.4, 1.6] }),
      line('rail', cls('rail', 'transit'), c.rail, w(12, 0.6, 17, 2)),
      line('minor-case', minor, c.casing, w(12.5, 0.4, 15, 4.6, 17, 13, 20, 60)),
      line('major-case', major, c.casing, w(9, 1, 13, 4.6, 16, 17, 20, 92)),
      line('minor', minor, c.road, w(13, 0.3, 15, 3, 17, 10, 20, 52)),
      line('major', major, c.main, w(9, 0.6, 13, 3.2, 16, 13.5, 20, 82)),
      { id: 'street-name', type: 'symbol', source: OSM, 'source-layer': 'transportation_name', minzoom: 14.5, layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-size': w(14, 10, 18, 13), 'text-pitch-alignment': 'map' }, paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.4 } },
      { id: 'water-name', type: 'symbol', source: OSM, 'source-layer': 'water_name', layout: { 'text-field': NAME, 'text-font': ['Noto Sans Italic'], 'text-size': 12 }, paint: { 'text-color': c.waterText, 'text-halo-color': c.halo, 'text-halo-width': 1 } },
      {
        id: 'houses', type: 'fill-extrusion', source: OSM, 'source-layer': 'building', minzoom: 14, filter: ['!=', ['get', 'hide_3d'], true],
        paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], HEIGHT, 4, c.wall, 40, c.wall2],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, HEIGHT],
          'fill-extrusion-base': BASE, 'fill-extrusion-vertical-gradient': true,
        },
      },
      {
        id: 'roofs', type: 'fill-extrusion', source: OSM, 'source-layer': 'building', minzoom: 14.4, filter: ['!=', ['get', 'hide_3d'], true],
        paint: {
          'fill-extrusion-color': c.roof,
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14.4, 0, 15.2, ['+', HEIGHT, 1.3]],
          'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14.4, 0, 15.2, HEIGHT],
          'fill-extrusion-vertical-gradient': false,
        },
      },
      { id: 'district', type: 'symbol', source: OSM, 'source-layer': 'place', filter: cls('suburb', 'quarter', 'neighbourhood', 'village', 'hamlet'), minzoom: 11, maxzoom: 16.5, layout: { 'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-size': 12.5, 'text-max-width': 8 }, paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.6 } },
      { id: 'city', type: 'symbol', source: OSM, 'source-layer': 'place', filter: cls('city', 'town'), maxzoom: 13, layout: { 'text-field': NAME, 'text-font': ['Noto Sans Bold'], 'text-size': w(5, 12, 12, 20) }, paint: { 'text-color': c.place, 'text-halo-color': c.halo, 'text-halo-width': 2 } },
    ],
  };
}
