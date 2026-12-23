/* The learning center as a snowy schoolhouse: gabled hall with a clock tower, two wings, lit windows,
   a signboard with the center's own name, pines, lanterns and a snowman. Units are meters. */
import {
  BufferGeometry, CanvasTexture, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, SRGBColorSpace,
} from 'three';
import { ball, box, cone, join, put, ring, rod } from './parts.js';

const WALL = '#ffe2bd';
const TRIM = '#ffffff';
const BLUE = '#2f5bff';
const DEEP = '#1b33c9';
const SNOW = '#ffffff';

/** A gable roof: a prism along x (width), ridge up, overhanging the walls. */
function gable(w, h, d, color, at) {
  const [x, y, z] = [w / 2, h, d / 2];
  const p = [
    -x, 0, z, x, 0, z, x, y, 0, -x, 0, z, x, y, 0, -x, y, 0, // front slope
    x, 0, -z, -x, 0, -z, -x, y, 0, x, 0, -z, -x, y, 0, x, y, 0, // back slope
    x, 0, z, x, 0, -z, x, y, 0, -x, 0, -z, -x, 0, z, -x, y, 0, // ends
    -x, 0, -z, x, 0, -z, x, 0, z, -x, 0, -z, x, 0, z, -x, 0, z, // under
  ];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  return put(g, color, { at });
}

function pine(x, z, s) {
  const tiers = [[2.5, 3, 2.4], [2, 2.6, 4.1], [1.4, 2.3, 5.7]];
  return [
    rod(0.32, 0.42, 1.4, '#8a5a3c', { at: [x, 0.6 * s, z], size: s }, 8),
    ...tiers.flatMap(([r, h, y], i) => [
      cone(r, h, ['#2c7a5c', '#33896a', '#3b9877'][i], { at: [x, y * s, z], size: s }, 10),
      cone(r * 0.72, h * 0.62, SNOW, { at: [x, (y + h * 0.215) * s, z], size: s }, 10),
    ]),
  ];
}

function windowAt(x, y, z, w = 1.7, h = 2.1) {
  return {
    frame: [box(w + 0.45, h + 0.45, 0.25, TRIM, { at: [x, y, z] }), box(w + 0.7, 0.26, 0.6, SNOW, { at: [x, y - h / 2 - 0.25, z + 0.18] })],
    glass: [box(w, h, 0.3, '#ffcf66', { at: [x, y, z + 0.02] })],
    bars: [box(0.12, h, 0.36, TRIM, { at: [x, y, z + 0.02] }), box(w, 0.12, 0.36, TRIM, { at: [x, y + 0.15, z + 0.02] })],
  };
}

function board(name) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 176;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 1024, 0);
  grad.addColorStop(0, DEEP);
  grad.addColorStop(1, BLUE);
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 176);
  g.strokeStyle = 'rgba(255,255,255,.9)';
  g.lineWidth = 8;
  g.strokeRect(10, 10, 1004, 156);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 96;
  const font = () => (g.font = `800 ${size}px system-ui, -apple-system, Roboto, sans-serif`);
  let label = String(name || 'Ilmify').trim();
  font();
  while (g.measureText(label).width > 930 && size > 46) {
    size -= 4;
    font();
  }
  while (g.measureText(label).width > 930 && label.length > 4) label = `${label.replace(/…$/, '').slice(0, -1)}…`;
  g.fillText(label, 512, 94);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function school(name, night) {
  const root = new Group();
  const win = [];
  const rows = [3.1, 6.7];
  // Hall and wings, front.
  for (const y of rows) {
    for (const x of [-6.1, -3.6, 3.6, 6.1]) win.push(windowAt(x, y, 5.6));
    for (const x of [-14.6, -11.6, 11.6, 14.6]) if (y < 5) win.push(windowAt(x, y, 4.1));
  }
  win.push(windowAt(0, 6.7, 5.6, 2.2, 2.1));
  const back = [-14.6, -11.6, -6.1, -2, 2, 6.1, 11.6, 14.6].map((x) => windowAt(x, 3.1, Math.abs(x) > 9 ? -4.1 : -5.6));
  const all = [...win, ...back];

  const solid = join([
    // ground: a cleared yard on a snow mound
    rod(21, 23.5, 0.7, SNOW, { at: [0, 0.2, 1], size: [1, 1, 0.78] }, 40),
    box(4.4, 0.12, 11, '#cdd8e8', { at: [0, 0.6, 11] }),
    // walls
    box(17, 9.4, 11, WALL, { at: [0, 5.1, 0] }),
    box(8.4, 5.6, 8, '#ffd3a3', { at: [-12.7, 3.2, 0] }), box(8.4, 5.6, 8, '#ffd3a3', { at: [12.7, 3.2, 0] }),
    box(17.3, 0.9, 11.3, '#c56b4a', { at: [0, 0.95, 0] }), box(8.7, 0.9, 8.3, '#c56b4a', { at: [-12.7, 0.95, 0] }), box(8.7, 0.9, 8.3, '#c56b4a', { at: [12.7, 0.95, 0] }),
    // roofs: blue eaves under thick snow
    gable(19.2, 4.6, 13.6, BLUE, [0, 9.7, 0]), gable(18.7, 4.7, 13, SNOW, [0, 10.25, 0]),
    gable(9.4, 2.9, 10, BLUE, [-13, 5.9, 0]), gable(8.9, 2.9, 9.5, SNOW, [-13, 6.4, 0]),
    gable(9.4, 2.9, 10, BLUE, [13, 5.9, 0]), gable(8.9, 2.9, 9.5, SNOW, [13, 6.4, 0]),
    // clock tower
    box(4.8, 6.4, 4.8, WALL, { at: [0, 13.6, 1.6] }), box(5.4, 0.5, 5.4, TRIM, { at: [0, 16.7, 1.6] }),
    cone(4.3, 4.6, BLUE, { at: [0, 19.1, 1.6], turn: [0, Math.PI / 4, 0] }, 4), cone(3.7, 3.9, SNOW, { at: [0, 19.75, 1.6], turn: [0, Math.PI / 4, 0] }, 4),
    rod(1.55, 1.55, 0.3, TRIM, { at: [0, 14.3, 4.1], turn: [Math.PI / 2, 0, 0] }, 28), ring(1.55, 0.16, DEEP, { at: [0, 14.3, 4.25] }),
    box(0.16, 1.05, 0.12, DEEP, { at: [0, 14.75, 4.32] }), box(0.8, 0.16, 0.12, DEEP, { at: [0.35, 14.3, 4.32] }),
    rod(0.09, 0.09, 4.4, '#dfe6f3', { at: [0, 23.4, 1.6] }, 8), ball(0.24, '#ffcf66', { at: [0, 25.6, 1.6] }, 10),
    // entrance: steps, columns, porch with snow
    box(6, 0.4, 2.6, '#dfe6f3', { at: [0, 0.75, 6.8] }), box(5, 0.4, 1.8, '#eef2fb', { at: [0, 1.1, 6.5] }),
    box(3.2, 3.6, 0.3, TRIM, { at: [0, 3, 5.6] }),
    ...[-2.4, 2.4].map((x) => rod(0.24, 0.28, 3.4, TRIM, { at: [x, 2.7, 7.4] }, 12)),
    box(6.2, 0.4, 2.6, BLUE, { at: [0, 4.55, 6.9] }), box(6, 0.42, 2.4, SNOW, { at: [0, 4.9, 6.9] }),
    ...all.flatMap((w) => [...w.frame, ...w.bars]),
    // chimney
    box(1.5, 3.6, 1.5, '#c56b4a', { at: [5.4, 13.4, -2.4] }), box(1.9, 0.5, 1.9, SNOW, { at: [5.4, 15.4, -2.4] }),
    // yard
    ...pine(-18.6, 8, 1), ...pine(18.8, 7.4, 1.12), ...pine(-20.4, -1, 0.8), ...pine(20.6, -2, 0.86), ...pine(-15.4, 11.6, 0.66), ...pine(14.2, -9.6, 1.05), ...pine(-12.8, -9.8, 0.95),
    // snowman by the path
    ball(1.05, SNOW, { at: [7.6, 1.4, 11] }), ball(0.78, SNOW, { at: [7.6, 2.8, 11] }), ball(0.58, SNOW, { at: [7.6, 3.9, 11] }),
    cone(0.12, 0.7, '#ff8a2a', { at: [7.6, 3.9, 11.8], turn: [Math.PI / 2, 0, 0] }, 8), ring(0.58, 0.17, '#e5384f', { at: [7.6, 3.4, 11], turn: [Math.PI / 2, 0, 0] }),
    rod(0.44, 0.48, 0.6, DEEP, { at: [7.6, 4.65, 11] }), rod(0.75, 0.75, 0.1, DEEP, { at: [7.6, 4.36, 11] }),
    ball(0.07, '#1b2140', { at: [7.38, 4.05, 11.52] }, 8), ball(0.07, '#1b2140', { at: [7.82, 4.05, 11.52] }, 8),
    // lantern posts
    ...[-3.4, 3.4].flatMap((x) => [rod(0.12, 0.16, 4, '#33406e', { at: [x, 2.6, 14.6] }, 8), cone(0.62, 0.5, '#33406e', { at: [x, 5.55, 14.6] }, 6), ball(0.36, SNOW, { at: [x, 5.8, 14.6], size: [1.3, 0.5, 1.3] }, 10)]),
  ]);
  root.add(new Mesh(solid, new MeshLambertMaterial({ vertexColors: true })));

  // Everything that glows: windows, door, lanterns, a garland under the eaves.
  const bulbs = ['#ff5d6e', '#ffd257', '#4fd6a0', '#6fa0ff'];
  const garland = Array.from({ length: 19 }, (_, i) => ball(0.23, bulbs[i % 4], { at: [-8.6 + i * 0.956, 9.5 - Math.abs(Math.sin((i / 18) * Math.PI * 3)) * 0.55, 6.75] }, 8));
  const glow = join([
    ...all.flatMap((w) => w.glass), box(2.5, 3.1, 0.36, night ? '#ffbe4d' : '#8a4f2f', { at: [0, 2.75, 5.62] }),
    ...[-3.4, 3.4].map((x) => ball(0.42, '#ffe08a', { at: [x, 5, 14.6] }, 12)), ...garland,
  ]);
  const lit = new MeshBasicMaterial({ vertexColors: true, color: night ? '#ffffff' : '#f4f0ea' });
  root.add(new Mesh(glow, lit));

  const sign = new Mesh(new PlaneGeometry(14.4, 2.475), new MeshBasicMaterial({ map: board(name) }));
  sign.position.set(0, 10.35, 7.15);
  root.add(sign);

  const flagGeo = new PlaneGeometry(3.1, 1.7, 8, 1);
  flagGeo.translate(1.55, 0, 0);
  const flat = flagGeo.attributes.position.array.slice();
  const flag = new Mesh(flagGeo, new MeshBasicMaterial({ color: BLUE, side: 2 }));
  flag.position.set(0.08, 24.5, 1.6);
  root.add(flag);

  let joy = 0;
  return {
    root, half: 15,
    cheer: () => (joy = 1.6),
    tick(t, dt) {
      const a = flagGeo.attributes.position;
      for (let i = 0; i < a.count; i++) a.setZ(i, Math.sin(t * 5 - flat[i * 3] * 1.7) * 0.13 * flat[i * 3]);
      a.needsUpdate = true;
      joy = Math.max(0, joy - dt);
      const k = joy * Math.sin(joy * 11) * 0.05;
      root.scale.set(1 - k, 1 + k * 1.6, 1 - k);
    },
  };
}
