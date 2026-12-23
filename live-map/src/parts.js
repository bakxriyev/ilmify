/* Small helpers to build cheerful low-poly models: many simple shapes merged into one mesh with
   vertex colours, so a whole character costs a few draw calls. */
import {
  BoxGeometry, CapsuleGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, Matrix4, Euler, Quaternion,
  SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const v = (a, d = 0) => (Array.isArray(a) ? new Vector3(...a) : new Vector3(a ?? d, a ?? d, a ?? d));

/** Places a shape and paints it: {at, turn, size}. */
export function put(geo, color, { at = [0, 0, 0], turn = [0, 0, 0], size = 1 } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.applyMatrix4(new Matrix4().compose(v(at), new Quaternion().setFromEuler(new Euler(...turn)), v(size, 1)));
  const c = new Color(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  return g;
}
export const ball = (r, color, o, seg = 18) => put(new SphereGeometry(r, seg, Math.round(seg * 0.75)), color, o);
export const box = (w, h, d, color, o) => put(new BoxGeometry(w, h, d), color, o);
export const cone = (r, h, color, o, seg = 16) => put(new ConeGeometry(r, h, seg), color, o);
export const rod = (r1, r2, h, color, o, seg = 16) => put(new CylinderGeometry(r1, r2, h, seg), color, o);
export const pill = (r, h, color, o) => put(new CapsuleGeometry(r, h, 5, 12), color, o);
export const ring = (r, t, color, o, arc = Math.PI * 2) => put(new TorusGeometry(r, t, 10, 28, arc), color, o);
export const join = (list) => mergeGeometries(list.flat(Infinity).filter(Boolean));
