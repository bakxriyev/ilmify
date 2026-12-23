/* Everything three-dimensional on the map that is ours: classmates, the center, confetti. Drawn as
   one MapLibre custom layer over the snowy houses. */
import {
  AmbientLight, CanvasTexture, Color, DirectionalLight, DoubleSide, DynamicDrawUsage, Group, HemisphereLight, InstancedMesh, Matrix4, Mesh,
  MeshBasicMaterial, Object3D, PlaneGeometry, Scene, SRGBColorSpace, Vector4, WebGLRenderer, Camera,
} from 'three';
import { MercatorCoordinate } from 'maplibre-gl';
import { figure, ride, SCARVES } from './figures.js';
import { school } from './building.js';

const FIG_PX = 58; // a classmate's height on screen
const HOUSE_PX = 138; // the center never gets narrower than this
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const turnTo = (a, b, k) => a + (((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI) * k;

/** How someone travels, with a little hysteresis so the picture does not flicker at the border. */
function modeFor(kmh, now) {
  const at = (n, on) => kmh >= (now === on ? n * 0.75 : n);
  if (at(22, 'drive')) return 'drive';
  if (at(8, 'ride') || (now === 'drive' && kmh >= 8)) return 'ride';
  if (at(1.5, 'walk')) return 'walk';
  return 'idle';
}

export class World {
  constructor(map, { night, calm }) {
    Object.assign(this, { map, night, calm, id: 'world', type: 'custom', renderingMode: '3d' });
    this.people = new Map();
    this.scene = new Scene();
    this.camera = new Camera();
    this.house = null;
    this.m = new Matrix4();
    this.v = new Vector4();
    this.t = 0;
    this.moving = false;
    this.onFrame = null;
    this.scene.add(new HemisphereLight(night ? '#b9c8ff' : '#ffffff', night ? '#5868a8' : '#c5d3ea', night ? 2.1 : 2.3), new AmbientLight('#ffffff', night ? 0.35 : 0.5));
    const sun = new DirectionalLight(night ? '#cfd8ff' : '#fff1dc', night ? 1.1 : 1.7);
    sun.position.set(-0.6, 1, 0.75);
    this.scene.add(sun);
    this.confetti = new Confetti(this.scene);
    this.shadowMap = shadowTexture();
    this.setOrigin(69.2797, 41.3111);
  }

  setOrigin(lng, lat) {
    const c = MercatorCoordinate.fromLngLat([lng, lat]);
    this.origin = c;
    this.s = c.meterInMercatorCoordinateUnits();
    this.lat = lat;
    this.toClip = new Matrix4().set(this.s, 0, 0, c.x, 0, 0, this.s, c.y, 0, this.s, 0, 0, 0, 0, 0, 1);
  }
  local(lng, lat) {
    const c = MercatorCoordinate.fromLngLat([lng, lat]);
    return { x: (c.x - this.origin.x) / this.s, z: (c.y - this.origin.y) / this.s };
  }
  lngLat(x, z) {
    return new MercatorCoordinate(this.origin.x + x * this.s, this.origin.y + z * this.s, 0).toLngLat();
  }

  onAdd(_, gl) {
    this.renderer = new WebGLRenderer({ canvas: this.map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
  }

  setCenter(center) {
    if (this.house) this.scene.remove(this.house.group);
    this.house = null;
    if (!center) return;
    const model = school(center.name, this.night);
    const group = new Group();
    group.add(model.root);
    const p = this.local(center.lng, center.lat);
    group.position.set(p.x, 0, p.z);
    this.scene.add(group);
    this.house = { ...p, group, model, radius: center.radius, k: 1 };
  }

  /** list: what the server (or this device) says now; `span` = seconds until the next news. */
  setPeople(list, span) {
    const seen = new Set();
    for (const p of list) {
      seen.add(p.id);
      let o = this.people.get(p.id);
      if (o && o.avatar !== p.avatar) {
        this.drop(o);
        o = null;
      }
      const at = this.local(p.lng, p.lat);
      if (!o) o = this.join(p, at);
      const far = Math.hypot(at.x - o.x, at.z - o.z);
      const still = p.kmh < 1.5 && far < Math.min(12, p.accuracy || 12) * 0.8;
      // Standing still, a phone's point wanders by a few meters: the figure should not.
      if (!still) {
        const jump = far > 1500;
        Object.assign(o, { fx: jump ? at.x : o.x, fz: jump ? at.z : o.z, tx: at.x, tz: at.z, u: 0, span: jump ? 0.01 : span });
        if (far > 3) o.face = Math.atan2(at.x - o.x, at.z - o.z);
      }
      if (p.kmh > 3 && p.heading !== null && p.heading !== undefined && p.heading >= 0) o.face = Math.PI - (p.heading * Math.PI) / 180;
      o.kmh = p.kmh || 0;
      o.online = p.online;
    }
    for (const [id, o] of this.people) if (!seen.has(id)) {
      this.drop(o);
      this.people.delete(id);
    }
    this.spread();
  }

  join(p, at) {
    const color = SCARVES[p.id % SCARVES.length];
    const fig = figure(p.avatar, color);
    const group = new Group();
    const seat = new Group();
    seat.add(fig.root);
    const shadow = new Mesh(new PlaneGeometry(1.25, 1.25), new MeshBasicMaterial({ map: this.shadowMap, transparent: true, depthWrite: false, color: this.night ? '#0a1230' : '#31456f' }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    group.add(shadow, seat);
    this.scene.add(group);
    const o = { id: p.id, avatar: p.avatar, color, fig, group, seat, shadow, ride: null, mode: 'idle', x: at.x, z: at.z, fx: at.x, fz: at.z, tx: at.x, tz: at.z, u: 1, span: 1, face: 0, yaw: 0, ox: 0, oz: 0, gx: 0, gz: 0, kmh: 0, online: p.online, joy: 0, born: 0, headY: 1, inside: false };
    this.people.set(p.id, o);
    return o;
  }
  drop(o) {
    this.scene.remove(o.group);
  }

  mpp() {
    return (40075016.686 * Math.cos((this.lat * Math.PI) / 180)) / (512 * 2 ** this.map.getZoom());
  }

  /**
   * Figures are far bigger than people, so friends standing close would cover each other and the
   * center. They step aside just enough on the screen; zoomed in, everyone is exactly in place.
   */
  spread() {
    const px = this.mpp();
    const ROOM = 66;
    // The camera looks from an angle: depth is squeezed on the screen, so it needs more ground.
    const deep = px / 0.74;
    const list = [...this.people.values()].sort((a, b) => a.id - b.id);
    const home = this.house && { x: this.house.x / px, z: this.house.z / deep, r: (19 * this.house.k) / px + 26 };
    let seat = 0;
    const row = Math.min(5, Math.max(1, list.filter((o) => this.atHome(o)).length));
    const spots = list.map((o) => {
      if (!o.inside) return { o, x: o.x / px, z: o.z / deep, fixed: false };
      // At the center they line up in its yard, like a class photo.
      const n = seat++;
      const line = Math.floor(n / 5);
      return { o, x: home.x + ((n % 5) - (row - 1) / 2 + (line % 2) * 0.5) * ROOM, z: home.z + home.r + 14 + line * 52, fixed: true };
    });
    for (let round = 0; round < 24; round++) {
      let calm = true;
      for (let i = 0; i < spots.length; i++) {
        const a = spots[i];
        if (home && !a.fixed) {
          const dx = a.x - home.x;
          const dz = a.z - home.z;
          const d = Math.hypot(dx, dz);
          if (d < home.r + 22) {
            const [ux, uz] = d > 0.5 ? [dx / d, dz / d] : [1, 0];
            a.x = home.x + ux * (home.r + 23);
            a.z = home.z + uz * (home.r + 23);
            calm = false;
          }
        }
        for (let j = i + 1; j < spots.length; j++) {
          const b = spots[j];
          if (a.fixed && b.fixed) continue;
          let dx = b.x - a.x;
          let dz = b.z - a.z;
          let d = Math.hypot(dx, dz);
          if (d >= ROOM) continue;
          if (d < 0.5) {
            // The very same spot: each leaves in a direction of its own.
            dx = Math.cos(j * 2.4);
            dz = Math.sin(j * 2.4);
            d = 1;
          }
          const push = (ROOM + 1 - d) / d / (a.fixed || b.fixed ? 1 : 2);
          if (!a.fixed) {
            a.x -= dx * push;
            a.z -= dz * push;
          }
          if (!b.fixed) {
            b.x += dx * push;
            b.z += dz * push;
          }
          calm = false;
        }
      }
      if (calm) break;
    }
    for (const { o, x, z } of spots) {
      o.gx = x * px - o.x;
      o.gz = z * deep - o.z;
    }
  }
  atHome(o) {
    o.inside = !!this.house && Math.hypot(o.tx - this.house.x, o.tz - this.house.z) <= this.house.radius * (o.inside ? 1.4 : 1);
    return o.inside;
  }

  celebrate(id, big) {
    const o = this.people.get(id);
    if (!o) return;
    o.joy = big ? 7 : 4;
    this.house?.model.cheer();
    if (!this.calm) this.confetti.burst(() => ({ x: o.group.position.x, z: o.group.position.z }), big ? 150 : 70);
  }

  step(dt) {
    this.t += dt;
    const px = this.mpp();
    if (Math.abs(px - (this.lastPx || 0)) > px * 0.02 || this.t - (this.spreadAt || 0) > 0.35) {
      this.lastPx = px;
      this.spreadAt = this.t;
      this.spread();
    }
    if (this.house) {
      this.house.k = Math.max(1, (px * HOUSE_PX) / 40);
      this.house.group.scale.setScalar(this.house.k);
      this.house.model.tick(this.t, dt);
    }
    let moving = false;
    for (const o of this.people.values()) {
      o.u = Math.min(1, o.u + dt / o.span);
      o.x = o.fx + (o.tx - o.fx) * o.u;
      o.z = o.fz + (o.tz - o.fz) * o.u;
      const ease = 1 - Math.exp(-dt * 5);
      o.ox += (o.gx - o.ox) * (o.born ? ease : 1);
      o.oz += (o.gz - o.oz) * (o.born ? ease : 1);
      o.born = Math.min(1, o.born + dt / 0.55);
      o.joy = Math.max(0, o.joy - dt);
      const travel = o.online && !o.inside ? modeFor(o.kmh, o.mode) : 'idle';
      if (travel !== o.mode) {
        if (o.ride) o.group.remove(o.ride.root);
        o.ride = travel === 'ride' || travel === 'drive' ? ride(travel, o.color) : null;
        if (o.ride) o.group.add(o.ride.root);
        o.mode = travel;
      }
      // At the center everyone is glad: a hop every few seconds, and a proper dance on arrival.
      const glad = o.joy > 0 || (o.inside && o.online && (this.t + o.id * 1.7) % 6 < 1.25);
      if (travel !== 'idle' || o.joy > 0) moving = true;
      o.yaw = turnTo(o.yaw, travel === 'idle' ? (this.map.getBearing() * -Math.PI) / 180 : o.face, 1 - Math.exp(-dt * 6));
      const scale = Math.max(2.4, px * FIG_PX) * (0.2 + 0.8 * (1 - (1 - o.born) ** 3)) * (o.ride ? 1.12 : 1);
      o.group.position.set(o.x + o.ox, 0, o.z + o.oz);
      o.group.rotation.y = o.yaw;
      o.group.scale.setScalar(scale);
      const bump = travel === 'drive' ? Math.abs(Math.sin(this.t * 13)) * 0.012 : 0;
      o.seat.position.y = o.ride ? o.ride.seat - 0.06 + bump : 0;
      o.ride?.spin((dt * o.kmh) / 3.6 / 1.2);
      o.shadow.scale.setScalar(o.mode === 'drive' ? 1.6 : 1);
      o.fig.pose(glad ? 'joy' : travel, this.calm ? dt * 0.4 : dt, o.kmh);
      o.headY = (o.fig.height + (o.ride ? o.ride.seat : 0) + o.fig.root.position.y) * scale;
    }
    this.confetti.step(dt, px);
    this.moving = moving || this.confetti.live;
  }

  /** Screen position (CSS px) of a point above the ground; null behind the camera. */
  project(x, y, z) {
    const v = this.v.set(x, y, z, 1).applyMatrix4(this.m);
    if (v.w <= 0) return null;
    const c = this.map.getContainer();
    return { x: (v.x / v.w * 0.5 + 0.5) * c.clientWidth, y: (0.5 - v.y / v.w * 0.5) * c.clientHeight };
  }

  render(gl, args) {
    const now = performance.now();
    const dt = clamp((now - (this.last || now)) / 1000, 0, 0.1);
    this.last = now;
    this.step(dt);
    this.m.fromArray(args.defaultProjectionData.mainMatrix).multiply(this.toClip);
    this.camera.projectionMatrix.copy(this.m);
    this.camera.projectionMatrixInverse.copy(this.m).invert();
    const cv = this.map.getCanvas();
    this.renderer.resetState();
    // Friends and the center are never hidden behind a house.
    gl.depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.renderer.setViewport(0, 0, cv.width, cv.height);
    this.renderer.render(this.scene, this.camera);
    this.renderer.resetState();
    this.onFrame?.();
  }
}

function shadowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  r.addColorStop(0, 'rgba(255,255,255,.5)');
  r.addColorStop(0.55, 'rgba(255,255,255,.26)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return new CanvasTexture(c);
}

class Confetti {
  constructor(scene) {
    this.n = 220;
    this.mesh = new InstancedMesh(new PlaneGeometry(6, 9), new MeshBasicMaterial({ side: DoubleSide }), this.n);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    ['#2f5bff', '#ffd257', '#e5384f', '#4fd6a0', '#ffffff', '#8b4dff'].forEach((c, i, all) => {
      for (let k = i; k < this.n; k += all.length) this.mesh.setColorAt(k, new Color(c));
    });
    this.group = new Group();
    this.group.add(this.mesh);
    scene.add(this.group);
    this.bits = [];
    this.o = new Object3D();
  }
  get live() {
    return this.bits.length > 0;
  }
  burst(where, n) {
    this.where = where;
    this.bits = Array.from({ length: Math.min(n, this.n) }, () => {
      const a = Math.random() * Math.PI * 2;
      const r = 30 + Math.random() * 90;
      return { x: 0, y: 60, z: 0, vx: Math.cos(a) * r, vz: Math.sin(a) * r, vy: 170 + Math.random() * 190, a, w: 3 + Math.random() * 7, life: 2.6 + Math.random() };
    });
  }
  step(dt, px) {
    this.mesh.visible = this.live;
    if (!this.live) return;
    const at = this.where();
    this.group.position.set(at.x, 0, at.z);
    this.group.scale.setScalar(px);
    this.bits = this.bits.filter((b) => (b.life -= dt) > 0 && b.y > -4);
    this.bits.forEach((b, i) => {
      b.vy -= 330 * dt;
      b.vy = Math.max(b.vy, -85);
      const drag = Math.exp(-dt * 1.1);
      b.vx *= drag;
      b.vz *= drag;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      b.a += b.w * dt;
      this.o.position.set(b.x, b.y, b.z);
      this.o.rotation.set(b.a, b.a * 0.7, b.a * 0.3);
      this.o.scale.setScalar(Math.min(1, b.life * 2));
      this.o.updateMatrix();
      this.mesh.setMatrixAt(i, this.o.matrix);
    });
    this.mesh.count = this.bits.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Portraits of the characters for the picker, drawn once with a renderer of their own. */
export function portraits(kinds, color) {
  const canvas = document.createElement('canvas');
  const r = new WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  r.setSize(220, 220, false);
  r.outputColorSpace = SRGBColorSpace;
  const cam = new Camera();
  // Orthographic, turned a little and seen from slightly above.
  cam.projectionMatrix.makeOrthographic(-0.66, 0.66, 0.66, -0.66, -5, 5);
  const out = {};
  for (const k of kinds) {
    const s = new Scene();
    s.add(new HemisphereLight('#ffffff', '#c5d3ea', 2.4), new AmbientLight('#ffffff', 0.5));
    const sun = new DirectionalLight('#fff1dc', 1.6);
    sun.position.set(-0.6, 1, 1);
    s.add(sun);
    const f = figure(k, color);
    f.pose('idle', 0, 0);
    const g = new Group();
    g.add(f.root);
    g.rotation.set(0.16, -0.42, 0);
    g.position.y = f.height > 1.15 ? -0.62 : -0.55;
    s.add(g);
    r.render(s, cam);
    out[k] = canvas.toDataURL('image/png');
  }
  r.dispose();
  r.forceContextLoss();
  return out;
}
