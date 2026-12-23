/* The characters classmates choose from, and what they ride. Each stands on y=0, about 1 unit tall,
   and looks towards +z. */
import { Group, Mesh, MeshLambertMaterial } from 'three';
import { ball, box, cone, join, pill, ring, rod } from './parts.js';

const INK = '#1b2140';
const eye = (x, y, z, r = 0.034) => [ball(r, INK, { at: [x, y, z] }, 10), ball(r * 0.38, '#ffffff', { at: [x + r * 0.3, y + r * 0.4, z + r * 0.75] }, 8)];
const eyes = (x, y, z, r) => [eye(-x, y, z, r), eye(x, y, z, r)];
const cheeks = (x, y, z, c = '#ffa3b1') => [-1, 1].map((s) => ball(0.04, c, { at: [s * x, y, z], size: [1.2, 0.75, 0.45] }, 10));

/** Bear, fox, bunny and cat share a body; ears, tail and colours make each its own. */
function critter({ fur, belly, inner, muzzle, ears, tail }) {
  const body = [
    pill(0.195, 0.13, fur, { at: [0, 0.32, 0] }),
    ball(0.16, belly, { at: [0, 0.31, 0.085], size: [0.95, 1.2, 0.8] }),
    ball(0.255, fur, { at: [0, 0.7, 0], size: [1.08, 0.96, 0.98] }, 24),
    ball(0.105, muzzle, { at: [0, 0.635, 0.205], size: [1.15, 0.8, 0.75] }),
    ball(0.032, INK, { at: [0, 0.675, 0.285], size: [1.3, 0.9, 0.8] }, 10),
    eyes(0.105, 0.735, 0.215),
    cheeks(0.165, 0.65, 0.185),
  ];
  for (const s of [-1, 1]) {
    if (ears === 'round') body.push(ball(0.085, fur, { at: [s * 0.185, 0.905, 0] }), ball(0.052, inner, { at: [s * 0.185, 0.905, 0.05] }));
    if (ears === 'point') body.push(cone(0.095, 0.2, fur, { at: [s * 0.16, 0.95, 0], turn: [0, 0, -s * 0.25], size: [1, 1, 0.6] }), cone(0.058, 0.13, inner, { at: [s * 0.158, 0.935, 0.035], turn: [0, 0, -s * 0.25], size: [1, 1, 0.5] }));
    if (ears === 'long') body.push(pill(0.055, 0.22, fur, { at: [s * 0.1, 1.05, -0.02], turn: [-0.12, 0, -s * 0.16], size: [1, 1, 0.65] }), pill(0.03, 0.18, inner, { at: [s * 0.1, 1.05, 0.016], turn: [-0.12, 0, -s * 0.16], size: [1, 1, 0.5] }));
  }
  const tails = {
    puff: [ball(0.075, '#ffffff', { at: [0, 0, -0.03] })],
    stub: [ball(0.055, fur, { at: [0, 0, 0] })],
    brush: [pill(0.075, 0.17, fur, { at: [0, 0.1, -0.12], turn: [-0.75, 0, 0] }), ball(0.075, '#ffffff', { at: [0, 0.215, -0.225], size: [1, 1.1, 1] })],
    thin: [pill(0.032, 0.2, fur, { at: [0, 0.1, -0.1], turn: [-0.7, 0, 0] }), ball(0.036, inner, { at: [0, 0.2, -0.185] })],
  };
  return {
    body, tail: { at: [0, 0.24, -0.19], geo: tails[tail] },
    arm: [pill(0.056, 0.13, fur, { at: [0, -0.075, 0] })], armAt: [0.205, 0.44, 0.02],
    leg: [pill(0.07, 0.05, fur, { at: [0, -0.045, 0] }), ball(0.08, fur, { at: [0, -0.1, 0.03], size: [0.95, 0.6, 1.25] })], legAt: [0.1, 0.155, 0],
    neck: 0.485, neckR: 0.165, hat: ears === 'long' ? null : [0, 0.9, 0, 1],
  };
}

const KIND = {
  penguin: () => ({
    body: [
      ball(0.3, '#26315f', { at: [0, 0.47, 0], size: [0.92, 1.42, 0.86] }, 26),
      ball(0.27, '#ffffff', { at: [0, 0.41, 0.07], size: [0.82, 1.24, 0.82] }, 24),
      ball(0.13, '#ffffff', { at: [-0.085, 0.705, 0.12], size: [0.95, 1, 0.85] }), ball(0.13, '#ffffff', { at: [0.085, 0.705, 0.12], size: [0.95, 1, 0.85] }),
      cone(0.058, 0.12, '#ff9d2e', { at: [0, 0.655, 0.275], turn: [Math.PI / 2, 0, 0], size: [1.2, 1, 0.8] }),
      eyes(0.082, 0.73, 0.225, 0.033), cheeks(0.15, 0.665, 0.2),
    ],
    arm: [ball(0.12, '#26315f', { at: [0, -0.13, 0], size: [0.38, 1.35, 0.8] })], armAt: [0.265, 0.58, 0],
    leg: [ball(0.088, '#ff9d2e', { at: [0, -0.04, 0.05], size: [1, 0.42, 1.35] })], legAt: [0.11, 0.075, 0.02],
    neck: 0.53, neckR: 0.225, hat: [0, 0.865, 0, 0.92],
  }),
  snowman: () => ({
    body: [
      ball(0.27, '#f7fbff', { at: [0, 0.25, 0], size: [1.05, 0.93, 1.02] }, 24),
      ball(0.2, '#ffffff', { at: [0, 0.56, 0] }, 22), ball(0.165, '#ffffff', { at: [0, 0.8, 0] }, 22),
      cone(0.032, 0.17, '#ff8a2a', { at: [0, 0.795, 0.235], turn: [Math.PI / 2, 0, 0] }),
      eyes(0.06, 0.85, 0.142, 0.026), cheeks(0.1, 0.785, 0.125),
      [0.62, 0.53, 0.3].map((y, i) => ball(0.024, INK, { at: [0, y, [0.19, 0.198, 0.272][i]] }, 8)),
    ],
    arm: [rod(0.012, 0.016, 0.26, '#7a5236', { at: [0, -0.12, 0] }, 8), rod(0.009, 0.01, 0.08, '#7a5236', { at: [0.025, -0.21, 0], turn: [0, 0, 0.8] }, 6)], armAt: [0.18, 0.62, 0], armOut: 0.9,
    leg: null, neck: 0.69, neckR: 0.135, hat: [0, 0.915, 0, 0.72],
  }),
  bear: () => critter({ fur: '#a86f45', belly: '#e9c9a3', inner: '#e9c9a3', muzzle: '#f1dcbf', ears: 'round', tail: 'stub' }),
  fox: () => critter({ fur: '#f2803a', belly: '#fff4e6', inner: '#5a3326', muzzle: '#fff4e6', ears: 'point', tail: 'brush' }),
  bunny: () => critter({ fur: '#e9e4f3', belly: '#ffffff', inner: '#ffb7c8', muzzle: '#ffffff', ears: 'long', tail: 'puff' }),
  cat: () => critter({ fur: '#7f8bb0', belly: '#eef2fb', inner: '#ffb7c8', muzzle: '#eef2fb', ears: 'point', tail: 'thin' }),
};

const mat = new MeshLambertMaterial({ vertexColors: true });
const cache = new Map();
const once = (k, make) => cache.get(k) ?? cache.set(k, make()).get(k);

const wear = (d, color) => once(`wear:${d.neck}:${d.hat}:${color}`, () => join([
  ring(d.neckR, 0.042, color, { at: [0, d.neck, 0.005], turn: [Math.PI / 2, 0, 0], size: [1, 0.95, 1.15] }),
  pill(0.036, 0.13, color, { at: [d.neckR * 0.5, d.neck - 0.1, d.neckR * 0.98], turn: [0.12, 0, 0.12], size: [1, 1, 0.5] }),
  ...(d.hat ? [
    ball(0.2 * d.hat[3], color, { at: [d.hat[0], d.hat[1] - 0.03, d.hat[2]], size: [1, 0.82, 1] }),
    ring(0.175 * d.hat[3], 0.036, '#ffffff', { at: [d.hat[0], d.hat[1] - 0.015, d.hat[2]], turn: [Math.PI / 2, 0, 0] }),
    ball(0.062, '#ffffff', { at: [d.hat[0], d.hat[1] + 0.15 * d.hat[3], d.hat[2]] }, 12),
  ] : []),
]));

export const SCARVES = ['#e5384f', '#2f5bff', '#14a06a', '#d98a00', '#8b4dff', '#0ea5b7', '#ec4899', '#ea580c'];

export function figure(kind, scarf) {
  const name = KIND[kind] ? kind : 'penguin';
  const d = once(`def:${name}`, KIND[name]);
  const part = (key, geo) => new Mesh(once(`${name}:${key}`, () => join(geo)), mat);
  const root = new Group();
  const body = new Group();
  root.add(body);
  body.add(part('body', d.body), new Mesh(wear(d, scarf), mat));
  const limb = (key, geo, at, side) => {
    if (!geo) return null;
    const m = part(key, geo);
    m.position.set(at[0] * side, at[1], at[2]);
    if (side < 0 && key === 'arm') m.scale.x = -1;
    (key === 'arm' ? body : root).add(m);
    return m;
  };
  const arms = [limb('arm', d.arm, d.armAt, 1), limb('arm', d.arm, d.armAt, -1)];
  const legs = [limb('leg', d.leg, d.legAt ?? [0, 0, 0], 1), limb('leg', d.leg, d.legAt ?? [0, 0, 0], -1)].filter(Boolean);
  let tail = null;
  if (d.tail) {
    tail = part('tail', d.tail.geo);
    tail.position.set(...d.tail.at);
    body.add(tail);
  }
  const rest = d.armOut ?? 0.28;
  let phase = Math.random() * 6;

  /** mode: idle | walk | ride | drive | joy */
  function pose(mode, dt, kmh) {
    const walk = mode === 'walk';
    phase += dt * (walk ? 5 + Math.min(6, kmh) * 0.9 : mode === 'joy' ? 7.5 : 2);
    const s = Math.sin(phase);
    const hop = mode === 'joy' ? Math.abs(s) : 0;
    root.position.y = hop * 0.34;
    body.rotation.z = walk ? s * 0.085 : mode === 'joy' ? s * 0.12 : 0;
    body.rotation.x = mode === 'ride' ? 0.12 : walk ? 0.07 : 0;
    body.position.y = walk ? Math.abs(s) * 0.028 : 0;
    const squash = mode === 'joy' ? 1 + (hop - 0.5) * 0.1 : 1 + Math.sin(phase) * 0.012;
    body.scale.set(2 - squash, squash, 2 - squash);
    const up = mode === 'joy' ? 2.55 + s * 0.3 : mode === 'ride' ? 0.9 : rest;
    arms.forEach((a, i) => {
      if (!a) return;
      const side = i ? -1 : 1;
      a.rotation.z = side * up;
      a.rotation.x = walk ? side * -s * 0.75 : mode === 'drive' ? -1.15 : mode === 'ride' ? -0.7 : 0;
    });
    legs.forEach((l, i) => {
      l.rotation.x = walk ? (i ? -1 : 1) * s * 0.7 : mode === 'ride' || mode === 'drive' ? -1.2 : 0;
      l.position.y = d.legAt[1] + (walk ? Math.max(0, (i ? 1 : -1) * Math.cos(phase)) * 0.03 : 0);
    });
    if (tail) tail.rotation.z = Math.sin(phase * (mode === 'idle' ? 0.9 : 1.6)) * 0.35;
  }
  return { root, pose, height: name === 'bunny' ? 1.22 : 1.08 };
}

/* ------------------------------------------------------------------ rides */

function sled() {
  const g = new Group();
  const wood = '#c98a4b';
  const red = '#d9354a';
  g.add(new Mesh(once('sled', () => join([
    [-0.15, 0, 0.15].map((x) => box(0.12, 0.035, 0.86, wood, { at: [x, 0.19, 0] })),
    [-0.24, 0.24].map((z) => box(0.46, 0.03, 0.06, '#a86c35', { at: [0, 0.165, z] })),
    [-0.19, 0.19].flatMap((x) => [
      box(0.035, 0.035, 0.86, red, { at: [x, 0.035, -0.04] }),
      ring(0.125, 0.018, red, { at: [x, 0.16, 0.39], turn: [0, Math.PI / 2, 0] }, Math.PI),
      ...[-0.24, 0.24].map((z) => rod(0.014, 0.014, 0.13, red, { at: [x, 0.1, z] }, 8)),
    ]),
  ])), mat));
  return { root: g, seat: 0.17, lift: 0.1, spin() {} };
}

function car(color) {
  const g = new Group();
  g.add(new Mesh(once(`car:${color}`, () => join([
    box(0.8, 0.24, 1.42, color, { at: [0, 0.3, 0] }),
    pill(0.12, 0.56, color, { at: [0, 0.38, 0.66], turn: [0, 0, Math.PI / 2] }), pill(0.12, 0.56, color, { at: [0, 0.38, -0.66], turn: [0, 0, Math.PI / 2] }),
    box(0.62, 0.05, 0.66, '#33406e', { at: [0, 0.425, -0.08] }),
    box(0.8, 0.12, 0.1, color, { at: [0, 0.47, -0.44] }),
    box(0.66, 0.2, 0.03, '#cfe9ff', { at: [0, 0.54, 0.3], turn: [-0.35, 0, 0] }),
    ball(0.3, '#ffffff', { at: [0, 0.42, 0.56], size: [1.05, 0.25, 0.55] }), ball(0.26, '#ffffff', { at: [0, 0.44, -0.62], size: [1.1, 0.28, 0.45] }),
    [-0.27, 0.27].flatMap((x) => [ball(0.07, '#fff3c2', { at: [x, 0.34, 0.75] }, 12), ball(0.05, '#ff6b6b', { at: [x, 0.34, -0.76] }, 10)]),
    box(0.84, 0.06, 0.06, '#e7ecf6', { at: [0, 0.2, 0.76] }), box(0.84, 0.06, 0.06, '#e7ecf6', { at: [0, 0.2, -0.76] }),
  ])), mat));
  const wheel = once('wheel', () => join([
    rod(0.16, 0.16, 0.12, '#232a45', { turn: [0, 0, Math.PI / 2] }, 18), rod(0.085, 0.085, 0.13, '#dfe6f3', { turn: [0, 0, Math.PI / 2] }, 12),
    box(0.135, 0.13, 0.03, '#aab6cf'),
  ]));
  const wheels = [[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([x, z]) => {
    const m = new Mesh(wheel, mat);
    m.position.set(x * 0.4, 0.16, z * 0.44);
    g.add(m);
    return m;
  });
  return { root: g, seat: 0.3, lift: 0.22, spin: (d) => wheels.forEach((m) => (m.rotation.x += d)) };
}

export const ride = (mode, color) => (mode === 'drive' ? car(color) : sled());
