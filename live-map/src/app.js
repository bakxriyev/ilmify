import { Map as LiveMap, setWorkerUrl, LngLatBounds } from 'maplibre-gl';
import { winterStyle } from './map-style.js';
import { portraits, World } from './world.js';
import { SCARVES } from './figures.js';
import { snowfall } from './snow.js';
import { icon } from './icons.js';
import { decimal, setLang, t } from './i18n.js';
import { call, onHost, send, standalone } from './host.js';

setWorkerUrl(new URL(`./${__WORKER__}`, import.meta.url).href);

const NAMES = { penguin: 'Pingvin', snowman: 'Qor odam', bear: 'Ayiqcha', fox: 'Tulki', bunny: 'Quyon', cat: 'Mushuk' };
const POLL = 4000;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const hour = new Date().getHours() + new Date().getMinutes() / 60;
const night = new URLSearchParams(location.search).has('night') || (!new URLSearchParams(location.search).has('day') && (hour < 7.6 || hour > 17.3));
document.body.classList.toggle('night', night);

const $ = (id) => document.getElementById(id);
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'on') e.addEventListener('click', v);
    else if (k === 'cls') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}

const S = { me: null, center: null, groups: [], avatars: [], group: null, people: [], total: 0, geo: 'off', here: null, picked: null, follow: false, busy: false, stale: 0, base: '', snow: true, platform: 'web' };
let map;
let world;
let flakes;
let art = {};
let ready = false;
let entered = false;

/* ---------------------------------------------------------------- numbers */

function meters(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(x)));
}
const dist = (m) => (m < 950 ? t('{n} m', { n: Math.max(10, Math.round(m / 10) * 10) }) : t('{n} km', { n: decimal(m < 9950 ? (m / 1000).toFixed(1) : Math.round(m / 1000)) }));
const ago = (s) => (s < 90 ? t('hozirgina') : s < 3600 ? t('{n} daqiqa oldin', { n: Math.round(s / 60) }) : t('{n} soat oldin', { n: Math.round(s / 3600) }));
const placed = () => S.center && S.center.lat !== null;
const kmh = (p) => t('{n} km/soat', { n: Math.round(p.kmh) });
const fast = (p) => p.online && p.kmh >= 1.5;
const photo = (p, folder = 'students') => (p ? (/^https?:/.test(p) ? p : `${S.base}/${p.includes('/') ? p.replace(/^\//, '') : `uploads/${folder}/${p}`}`) : '');

function status(p) {
  if (!p.online) return ago(p.age);
  if (p.at) return t('Markazda');
  if (fast(p)) return kmh(p);
  return placed() ? dist(meters(p, S.center)) : t('hozir shu yerda');
}

/* ------------------------------------------------------------------ people */

/** The server's list, with this device's own fresh point in place of its last saved one. */
function roster() {
  const list = S.people.map((p) => ({ ...p, mine: p.id === S.me.id }));
  if (S.me.sharing && S.here) {
    const mine = { id: S.me.id, first_name: S.me.first_name, last_name: S.me.last_name, photo: S.me.photo, avatar: S.me.avatar, online: true, age: 0, mine: true, ...S.here };
    // The device falls silent when it stops.
    if (Date.now() - S.hereAt > 12000) mine.kmh = 0;
    const i = list.findIndex((p) => p.mine);
    // A coarse laptop guess does not replace what the phone reports.
    if (i < 0) list.push(mine);
    else if (!(list[i].online && list[i].accuracy * 2 < mine.accuracy)) list[i] = mine;
    else list[i].avatar = S.me.avatar;
  }
  const out = S.me.sharing ? list : list.filter((p) => !p.mine);
  for (const p of out) p.at = !!placed() && meters(p, S.center) <= S.center.radius * (arrived.get(p.id) ? 1.4 : 1);
  return out.sort((a, b) => b.mine - a.mine || b.online - a.online || a.id - b.id);
}

const arrived = new Map();
function greet(list) {
  for (const p of list) {
    const was = arrived.get(p.id);
    arrived.set(p.id, p.at);
    if (was !== false || !p.at || !p.online) continue;
    world.celebrate(p.id, p.mine);
    say(p.id, p.mine ? null : t('Markazda'));
    toast(p.mine ? t('Yetib keldingiz! Markaz sizni kutyapti') : t('{name} markazga yetib keldi', { name: p.first_name }));
    if (p.mine) {
      send({ t: 'sound', k: 'complete' });
      send({ t: 'haptic', k: 'success' });
    }
  }
}

let list = [];
function refresh(span = POLL / 1000 + 0.4) {
  if (!ready) return;
  list = roster();
  if (S.picked && !list.some((p) => p.id === S.picked)) S.picked = null;
  world.setPeople(list, span);
  drawTags();
  greet(list);
  drawAccuracy();
  drawDock();
  drawTop();
}

async function poll() {
  if (document.hidden || !S.group) return;
  const g = S.group;
  try {
    const r = await call('GET', `/live-map/group/${g}`);
    if (g !== S.group) return;
    S.people = r.people;
    S.total = r.total;
    // Switched on or off on another device: the switch here follows.
    if (typeof r.sharing === 'boolean' && !S.busy) S.me.sharing = r.sharing;
    if (S.stale >= 2) toast(null);
    S.stale = 0;
  } catch {
    if (++S.stale === 2) toast(t('Aloqa yo‘q, qayta ulanmoqda…'), true);
    return;
  }
  refresh();
  if (!entered && ready) enter();
}

/* -------------------------------------------------------------- tags on map */

const tags = new Map();
const face = (p, dot) => {
  const f = h('span', { cls: 'face' });
  const initials = h('b', null, `${(p.first_name || '?')[0]}${(p.last_name || '')[0] || ''}`.toUpperCase());
  const src = photo(p.photo);
  if (src) {
    const img = h('img', { src, alt: '', draggable: 'false' });
    img.onerror = () => img.replaceWith(initials);
    f.append(img);
  } else f.append(initials);
  if (dot) f.append(h('i'));
  return f;
};

function drawTags() {
  const seen = new Set();
  for (const p of list) {
    seen.add(p.id);
    let g = tags.get(p.id);
    const key = `${p.photo}|${p.first_name}`;
    if (!g || g.key !== key) {
      g?.el.remove();
      const name = h('span', null, p.mine ? t('Siz') : p.first_name);
      const em = h('em');
      const el = h('div', { cls: 'tag', on: () => pick(p.id) }, h('div', { cls: 'in' }, face(p, true), h('div', { cls: 'name' }, name, em)));
      $('tags').append(el);
      g = { el, em, key };
      tags.set(p.id, g);
    }
    g.em.textContent = fast(p) ? kmh(p) : '';
    g.el.className = `tag${p.mine ? ' mine' : ''}${p.online ? ' live' : ' away'}${S.picked === p.id ? ' picked' : ''}`;
  }
  for (const [id, g] of tags) if (id !== 'house' && !seen.has(id)) {
    g.el.remove();
    tags.delete(id);
  }
  if (placed() && !tags.has('house')) {
    const logo = h('span', { cls: 'logo' });
    const src = photo(S.center.logo, 'centers');
    if (src) {
      const img = h('img', { src, alt: '' });
      img.onerror = () => img.replaceWith(icon('school', 18));
      logo.append(img);
    } else logo.append(icon('school', 18));
    const el = h('div', { cls: 'tag house', on: () => goCenter() }, h('div', { cls: 'in' }, logo, h('span', null, S.center.name)));
    $('tags').append(el);
    tags.set('house', { el });
  }
}

function say(id, text) {
  const g = tags.get(id);
  if (!g || !text) return;
  g.el.querySelector('.say')?.remove();
  const s = h('span', { cls: 'say' }, text);
  g.el.firstChild.append(s);
  setTimeout(() => s.remove(), 4200);
}

/** Every frame: each tag sits right above its figure's head. */
function placeTags() {
  const far = map.getZoom() < 12;
  for (const [id, g] of tags) {
    let at = null;
    if (id === 'house') {
      const b = world.house;
      if (b) at = world.project(b.x, 27.5 * b.k, b.z);
      lift += (liftTo - lift) * 0.14;
      if (at) at.y -= lift;
    } else {
      const o = world.people.get(id);
      if (o) at = world.project(o.group.position.x, o.headY, o.group.position.z);
    }
    const show = at && at.x > -140 && at.x < innerWidth + 140 && at.y > -60 && at.y < innerHeight + 160;
    g.el.style.display = show ? '' : 'none';
    if (!show) continue;
    g.el.style.transform = `translate3d(${at.x.toFixed(1)}px, ${(at.y - 8).toFixed(1)}px, 0)`;
    g.el.style.zIndex = id === S.picked ? 9999 : id === S.me.id ? 9000 : Math.max(0, Math.round(at.y));
    g.at = at;
    g.el.classList.toggle('far', far && id !== 'house');
  }
  if (performance.now() - tidied > 240) tidy();
}

/** Names that would lie on top of each other give way: the chosen one, me and whoever moves stay. */
let tidied = 0;
function tidy() {
  tidied = performance.now();
  const rank = new Map(list.map((p) => [p.id, (p.id === S.picked ? 8 : 0) + (p.mine ? 4 : 0) + (fast(p) ? 2 : 0) + (p.online ? 1 : 0)]));
  const shown = [];
  const order = [...tags].filter(([id, g]) => g.at && g.el.style.display !== 'none' && id !== 'house').sort((a, b) => (rank.get(b[0]) || 0) - (rank.get(a[0]) || 0) || b[1].at.y - a[1].at.y);
  for (const [id, g] of order) {
    g.pill ??= g.el.querySelector('.name');
    const w = g.pill.offsetWidth || g.w || 70;
    g.w = w;
    // The pill keeps its place on the screen while the camera moves, so it needs some air to come back.
    const air = g.hid ? 8 : 0;
    const box = { l: g.at.x - w / 2 - air, r: g.at.x + w / 2 + air, t: g.at.y - 24 - air, b: g.at.y + air };
    const face = (o) => o !== g.at && box.l < o.x + 19 && box.r > o.x - 19 && box.t < o.y - 20 && box.b > o.y - 58;
    const hits = order.some(([, o]) => face(o.at)) || shown.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t);
    g.hid = hits && (rank.get(id) || 0) < 4;
    g.el.classList.toggle('hush', g.hid);
    if (!g.hid) shown.push(box);
  }
  // The center's sign rises above whoever stands in front of it.
  const sign = tags.get('house');
  if (!sign?.at) return;
  const half = (sign.w ??= sign.el.firstChild.offsetWidth) / 2 + 4;
  const foot = sign.at.y + lift - 8;
  const heads = order.map(([, g]) => g.at).filter((a) => Math.abs(a.x - sign.at.x) < half + 19);
  const ceiling = innerWidth >= 760 ? 0 : S.groups.length > 1 ? 118 : 72;
  // How much of the sign would be covered at a height; the lowest clear one wins.
  const cost = (up) => heads.reduce((n, a) => n + Math.max(0, Math.min(foot - up, a.y) - Math.max(foot - up - 42, a.y - 62)), up * 0.04 + Math.abs(up - liftTo) * 0.05 + (foot > ceiling + 44 && foot - up - 44 < ceiling ? 500 : 0));
  liftTo = [0, 15, 30, 45, 60, 75, 90, 105, 120, 135].reduce((best, up) => (cost(up) < cost(best) - 0.01 ? up : best), 0);
}
let lift = 0;
let liftTo = 0;

function drawAccuracy() {
  const src = map.getSource('mine');
  if (!src) return;
  const me = list.find((p) => p.mine);
  const r = me && !me.at && me.accuracy > 25 && me.accuracy < 3000 ? me.accuracy : 0;
  const ring = [];
  if (r) for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    ring.push([me.lng + (Math.cos(a) * r) / (111320 * Math.cos((me.lat * Math.PI) / 180)), me.lat + (Math.sin(a) * r) / 110540]);
  }
  src.setData({ type: 'FeatureCollection', features: r ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }] : [] });
}

/* ------------------------------------------------------------------ camera */

const pad = () => (innerWidth >= 760 ? { top: 150, bottom: 90, left: 430, right: 100 } : { top: 190, bottom: ($('ui').querySelector('.dock')?.offsetHeight || 200) + 40, left: 78, right: 78 });
const VIEW = { pitch: 58, bearing: -16 };

function fitAll(ms = 1400, near = false) {
  let pts = list.some((p) => p.online) ? list.filter((p) => p.online) : list;
  // The first look is at those around the center; one friend across the city does not shrink them all.
  if (near && placed()) {
    const close = pts.filter((p) => meters(p, S.center) < 1200);
    pts = close.length ? [...close, ...pts.filter((p) => p.mine)] : pts;
    if (pts.some((p) => p.mine && meters(p, S.center) > 6000)) pts = close.length ? close : pts;
  }
  const b = new LngLatBounds();
  pts.forEach((p) => b.extend([p.lng, p.lat]));
  if (placed()) b.extend([S.center.lng, S.center.lat]);
  if (b.isEmpty()) return;
  const cam = map.cameraForBounds(b, { padding: pad(), maxZoom: 16.7, bearing: VIEW.bearing, pitch: VIEW.pitch });
  if (!cam) return;
  const one = pts.length + (placed() ? 1 : 0) < 2;
  map.easeTo({ ...cam, ...VIEW, zoom: Math.min(16.7, cam.zoom + (one ? 0 : 0.2)), offset: [0, one ? 40 : 0], duration: calm ? 0 : ms });
}
function goTo(lng, lat, zoom, dy = 0) {
  const left = innerWidth >= 760 ? 200 : 0;
  map.flyTo({ center: [lng, lat], zoom, ...VIEW, offset: [left, dy], duration: calm ? 0 : 1300, essential: true });
}
function goCenter() {
  unpick();
  if (placed()) goTo(S.center.lng, S.center.lat, 17, innerWidth >= 760 ? 60 : -10);
}
function pick(id) {
  const p = list.find((x) => x.id === id);
  if (!p) return;
  S.picked = id;
  S.follow = true;
  const o = world.people.get(id);
  const at = world.lngLat(o.group.position.x, o.group.position.z);
  goTo(at.lng, at.lat, Math.max(16.4, Math.min(17.6, map.getZoom())), -20);
  followFrom = performance.now() + 1350;
  send({ t: 'haptic', k: 'tap' });
  drawTags();
  drawDock();
}
function unpick() {
  S.picked = null;
  S.follow = false;
  drawTags();
  drawDock();
}
let followFrom = 0;
function followStep() {
  if (!S.follow || !S.picked || performance.now() < followFrom || map.isMoving()) return;
  const o = world.people.get(S.picked);
  if (!o || (o.kmh < 1.5 && o.u >= 1)) return;
  const at = world.lngLat(o.group.position.x, o.group.position.z);
  map.easeTo({ center: at, offset: [innerWidth >= 760 ? 200 : 0, -20], duration: 900, easing: (x) => x });
}

/** The first look: from high above the city down to the group. */
function enter() {
  entered = true;
  drawTags();
  $('map').classList.add('on');
  if (!list.length && !placed()) return map.jumpTo({ center: [69.2797, 41.3111], zoom: 12.5, ...VIEW });
  fitAll(0, true);
  if (calm) return;
  const end = { center: map.getCenter(), zoom: map.getZoom(), ...VIEW };
  map.jumpTo({ ...end, zoom: Math.max(3, end.zoom - 2.6), pitch: 20, bearing: end.bearing - 50 });
  map.easeTo({ ...end, duration: 2600, easing: (x) => 1 - (1 - x) ** 4 });
}

/* ---------------------------------------------------------------------- ui */

let toastEl = null;
let toastTimer = 0;
function toast(text, stay) {
  clearTimeout(toastTimer);
  toastEl?.remove();
  toastEl = null;
  if (!text) return;
  toastEl = h('div', { cls: 'toast', role: 'status' }, text);
  if (S.groups.length > 1) toastEl.style.marginTop = '44px';
  $('ui').append(toastEl);
  if (!stay) toastTimer = setTimeout(() => toast(null), 4200);
}

const els = {};
function frame() {
  $('ui').textContent = '';
  els.title = h('div', { cls: 'title glass' });
  els.ava = h('button', { cls: 'round glass ava', 'aria-label': t('Avatarim'), on: () => avatarSheet() });
  els.chips = h('div', { cls: 'chips', role: 'tablist' });
  els.body = h('div', { cls: 'body' });
  $('ui').append(
    h('div', { cls: 'top' }, S.noBack ? null : h('button', { cls: 'round glass', 'aria-label': t('Orqaga'), on: () => send({ t: 'back' }) }, icon('back')), els.title, els.ava),
    els.chips,
    h('a', { cls: 'osm', href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, '© OpenStreetMap · OpenFreeMap'),
    h('div', { cls: 'fabs' },
        placed() ? h('button', { cls: 'round glass', 'aria-label': t('O‘quv markaz'), title: t('O‘quv markaz'), on: goCenter }, icon('school')) : null,
        h('button', { cls: 'round glass', 'aria-label': t('Mening joyim'), title: t('Mening joyim'), on: () => (list.some((p) => p.mine) ? pick(S.me.id) : S.me.sharing ? share(true) : consentSheet()) }, icon('me')),
        h('button', { cls: 'round glass', 'aria-label': t('Hammani ko‘rsatish'), title: t('Hammani ko‘rsatish'), on: () => { unpick(); fitAll(); } }, icon('all'))),
    h('div', { cls: 'dock glass' }, els.body),
  );
  // The round buttons stand on top of the panel, whatever its height.
  new ResizeObserver(([e]) => document.documentElement.style.setProperty('--dock', `${Math.round(e.target.offsetHeight)}px`)).observe($('ui').querySelector('.dock'));
  if (S.groups.length > 1) for (const g of S.groups) els.chips.append(h('button', { cls: 'chip glass', role: 'tab', 'data-g': g.id, on: () => setGroup(g.id) }, g.name));
  drawTop();
  drawDock();
}

function drawTop() {
  if (!els.title) return;
  const g = S.groups.find((x) => x.id === S.group);
  const n = list.length;
  els.title.replaceChildren(h('b', null, g?.name || t('Jonli xarita')), h('small', null, [n ? t('{n} kishi xaritada', { n }) : t('Xaritada hech kim yo‘q'), g?.branch].filter(Boolean).join(' · ')));
  if (els.ava.dataset.k !== S.me.avatar) {
    els.ava.dataset.k = S.me.avatar;
    els.ava.replaceChildren(h('img', { src: art[S.me.avatar] || '', alt: '' }));
  }
  for (const c of els.chips.children) c.setAttribute('aria-selected', String(c.dataset.g === String(S.group)));
}

let stripAt = 0;
function drawDock() {
  if (!els.body) return;
  const old = els.body.querySelector('.strip');
  if (old) stripAt = old.scrollLeft;
  const p = S.picked && list.find((x) => x.id === S.picked);
  const kids = [];
  if (p) kids.push(personCard(p));
  else if (list.length) {
    kids.push(h('div', { cls: 'strip' }, list.map((x) => h('button', { cls: `who${x.online ? ' live' : ' away'}`, on: () => pick(x.id) }, face(x, true), h('b', null, x.mine ? t('Siz') : x.first_name), h('small', { cls: fast(x) || (x.online && x.at) ? 'hot' : '' }, status(x))))));
  } else kids.push(h('p', { cls: 'hint' }, t('Hali hech kim yoqmagan. Birinchi bo‘ling!')));
  if (!placed()) kids.push(h('p', { cls: 'hint' }, t('Markaz hali xaritaga qo‘yilmagan')));
  kids.push(shareRow());
  els.body.replaceChildren(...kids);
  const strip = els.body.querySelector('.strip');
  if (strip) strip.scrollLeft = stripAt;
}

function personCard(p) {
  const where = !p.online ? ago(p.age) : p.at ? t('Markazda') : placed() ? t('Markazgacha {d}', { d: dist(meters(p, S.center)) }) : t('hozir shu yerda');
  return h('div', { cls: `card ${p.online ? 'live' : 'away'}` },
    face(p, true),
    h('div', null, h('b', { cls: 'nm' }, p.mine ? t('Siz') : `${p.first_name} ${p.last_name || ''}`), h('small', null, where)),
    fast(p) ? h('div', { cls: 'speed' }, h('b', null, String(Math.round(p.kmh))), h('small', null, t('{n} km/soat', { n: '' }).trim())) : null,
    h('button', { cls: 'round x', 'aria-label': t('Yopish'), on: () => { unpick(); fitAll(); } }, icon('close', 18)));
}

function shareRow() {
  const on = S.me.sharing;
  let note = on ? t('Yoqilgan. Faqat guruhdoshlaringiz ko‘radi') : t('O‘chiq. Siz ko‘rinmaysiz, boshqalarni ko‘rasiz');
  let bad = false;
  let act = null;
  if (on && S.geo === 'on' && !S.here) note = t('Joylashuvingiz aniqlanmoqda…');
  if (on && S.geo === 'off') {
    note = t('Bu qurilma joylashuvni yubormayapti');
    act = h('button', { cls: 'btn small', on: () => share(true) }, t('Yoqish'));
  }
  if (S.geo === 'blocked' && (on || S.tried)) {
    bad = true;
    note = S.platform === 'app' ? t('Joylashuvga ruxsat berilmagan') : t('Brauzer manzil satridagi qulf belgisini bosib, joylashuvga ruxsat bering.');
    if (S.platform === 'app') act = h('button', { cls: 'btn small', on: () => send({ t: 'settings' }) }, t('Sozlamalarni ochish'));
  }
  if (S.geo === 'unavailable' && (on || S.tried)) {
    bad = true;
    note = t('Bu qurilmada joylashuvni aniqlab bo‘lmadi');
  }
  return h('div', { cls: 'share' }, h('div', null, h('b', null, t('Meni xaritada ko‘rsatish')), h('small', { cls: bad ? 'bad' : '' }, note)), act,
    h('button', { cls: 'sw', role: 'switch', 'aria-checked': String(on), 'aria-busy': String(S.busy), 'aria-label': t('Meni xaritada ko‘rsatish'), on: () => share(!S.me.sharing) }));
}

function share(on) {
  if (S.busy) return;
  S.busy = true;
  S.tried = on;
  send({ t: 'share', on });
  send({ t: 'haptic', k: 'tap' });
  drawDock();
  // The system's own permission question may stay open for a while.
  clearTimeout(share.timer);
  share.timer = setTimeout(() => {
    S.busy = false;
    drawDock();
  }, 60000);
}

function sheet(...kids) {
  closeSheet();
  const v = h('div', { cls: 'veil', id: 'veil' }, h('div', { cls: 'sheet', role: 'dialog', 'aria-modal': 'true' }, ...kids));
  $('ui').append(v);
  return v;
}
const closeSheet = () => $('veil')?.remove();

function picker(onPick) {
  const box = h('div', { cls: 'picks', role: 'radiogroup', 'aria-label': t('Avataringizni tanlang') });
  let now = S.me.avatar;
  box.append(...S.avatars.filter((k) => art[k]).map((k) => h('button', { cls: 'pick', role: 'radio', 'aria-checked': String(k === now), 'data-k': k, on: () => {
    now = k;
    for (const b of box.children) b.setAttribute('aria-checked', String(b.dataset.k === k));
    send({ t: 'haptic', k: 'tap' });
    onPick(k);
  } }, h('img', { src: art[k], alt: '' }), t(NAMES[k]))));
  return box;
}

async function saveAvatar(k) {
  const before = S.me.avatar;
  S.me.avatar = k;
  refresh(1);
  try {
    await call('PUT', '/live-map/me', { avatar: k });
  } catch {
    if (S.me.avatar === k) S.me.avatar = before;
    refresh(1);
    toast(t('Saqlanmadi. Qayta urinib ko‘ring'));
  }
}

function avatarSheet() {
  const v = sheet(h('h1', null, t('Avataringizni tanlang')), picker(saveAvatar), h('button', { cls: 'btn', on: closeSheet }, t('Tayyor')));
  v.addEventListener('click', (e) => e.target === v && closeSheet());
}

function consentSheet() {
  let chosen = S.me.avatar;
  const li = (k, text) => h('li', null, icon(k), h('span', null, text));
  sheet(
    h('h1', null, t('Guruhdoshlaringiz qorli xaritada')),
    h('p', null, t('Kim yo‘lda, kim yetib kelgan, hammasi jonli ko‘rinadi. Siz ham qo‘shilasizmi?')),
    picker((k) => (chosen = k)),
    h('ul', null, li('shield', t('Sizni faqat guruhdoshlaringiz ko‘radi')), li('phone', t('Joylashuv faqat ilova yoki sayt ochiq paytda yuboriladi')), li('off', t('Istalgan payt o‘chirasiz, joyingiz darhol o‘chadi'))),
    h('div', null,
      h('button', { cls: 'btn', on: async () => {
        closeSheet();
        if (chosen !== S.me.avatar) await saveAvatar(chosen);
        share(true);
      } }, icon('pin', 20), t('Ha, meni ko‘rsat')),
      h('button', { cls: 'btn soft', on: () => {
        closeSheet();
        // Remembered, so the question is asked once.
        S.me.avatar = chosen;
        S.me.asked = true;
        refresh(1);
        call('PUT', '/live-map/me', { sharing: false, avatar: chosen }).catch(() => {});
      } }, icon('eye', 20), t('Hozircha faqat ko‘raman'))),
  );
}

function full(...kids) {
  $('full')?.remove();
  if (kids.length) $('ui').append(h('div', { cls: 'full', id: 'full' }, ...kids));
}
const backButton = () => (S.noBack ? null : h('button', { cls: 'btn soft', on: () => send({ t: 'back' }) }, t('Orqaga')));

/* ------------------------------------------------------------------- start */

function setGroup(id) {
  if (id === S.group) return;
  S.group = id;
  S.people = [];
  S.picked = null;
  S.follow = false;
  arrived.clear();
  refresh();
  poll().then(() => entered && fitAll(1400, true));
}

async function open() {
  full(h('div', { cls: 'spin', role: 'status', 'aria-label': t('Jonli xarita') }));
  try {
    const r = await call('GET', '/live-map');
    Object.assign(S, { me: { ...r.me, id: Number(r.me.id) }, center: r.center, groups: r.groups, avatars: r.avatars });
  } catch {
    return full(h('b', null, t('Xarita ochilmadi')), h('p', null, t('Internetni tekshirib, qayta urinib ko‘ring.')), h('button', { cls: 'btn', on: open }, t('Qayta urinish')), backButton());
  }
  if (!S.groups.length) return full(h('b', null, t('Siz hali guruhga qo‘shilmagansiz')), h('p', null, t('Guruhga qo‘shilganingizdan keyin guruhdoshlaringiz shu yerda ko‘rinadi.')), backButton());
  S.group = S.groups[0].id;
  try {
    art = portraits(S.avatars, SCARVES[S.me.id % SCARVES.length]);
    start();
  } catch (e) {
    console.error(e);
    full(h('b', null, t('Bu telefon 3D xaritani ko‘rsata olmaydi')), backButton());
  }
}

function start() {
  const at = placed() ? [S.center.lng, S.center.lat] : [69.2797, 41.3111];
  map = new LiveMap({
    container: 'map', style: winterStyle(night), center: at, zoom: 13, pitch: VIEW.pitch, bearing: VIEW.bearing, maxPitch: 70, minZoom: 3, maxZoom: 19.5,
    attributionControl: false, pixelRatio: Math.min(devicePixelRatio || 1, 2), canvasContextAttributes: { antialias: true, powerPreference: 'high-performance' }, dragRotate: true, fadeDuration: 200,
  });
  window.__map = standalone ? map : undefined;
  map.on('error', (e) => console.warn(e?.error?.message || 'map'));
  world = new World(map, { night, calm });
  if (placed()) world.setOrigin(S.center.lng, S.center.lat);
  world.onFrame = placeTags;
  // The style is enough to begin: tiles, however slow, fill in under the figures.
  map.once('style.load', () => {
    map.addSource('mine', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'mine', type: 'fill', source: 'mine', paint: { 'fill-color': '#2f5bff', 'fill-opacity': 0.13 } }, 'houses');
    if (placed()) {
      // The houses that stand where the center does give way to it.
      const away = ['all', ['!=', ['get', 'hide_3d'], true], ['>', ['distance', { type: 'Point', coordinates: at }], 34]];
      map.setFilter('houses', away);
      map.setFilter('roofs', away);
      world.setCenter(S.center);
    }
    map.addLayer(world);
    ready = true;
    full();
    frame();
    refresh();
    poll();
    if (!S.me.asked) setTimeout(consentSheet, calm ? 0 : 900);
  });
  map.on('dragstart', () => (S.follow = false));
  flakes = S.snow && !calm ? snowfall($('snow'), night) : null;
  setInterval(poll, POLL);
  document.addEventListener('visibilitychange', () => !document.hidden && poll());

  let last = performance.now();
  let odd = false;
  // A weak phone gets fewer pixels first, then no falling snow.
  let level = 0;
  let slow = { n: 0, ms: 0 };
  const watchSpeed = (ms) => {
    if (level > 1 || !entered || ms > 400) return;
    slow.n++;
    slow.ms += ms;
    if (slow.n < 90) return;
    if (slow.ms / slow.n > 44) {
      level++;
      if (level === 1) map.setPixelRatio(1);
      else {
        flakes = null;
        $('snow').remove();
      }
    }
    slow = { n: 0, ms: 0 };
  };
  const loop = (now) => {
    requestAnimationFrame(loop);
    if (document.hidden) return (last = now);
    odd = !odd;
    // Full rate while something travels or the camera moves, half of it when the scene is quiet.
    if (!(world.moving || map.isMoving()) && odd) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    watchSpeed(now - last);
    last = now;
    followStep();
    flakes?.(dt, now / 1000);
    map.triggerRepaint();
  };
  requestAnimationFrame(loop);
}

onHost((m) => {
  if (m.t === 'init' && !S.started) {
    S.started = true;
    Object.assign(S, { base: m.base || location.origin, snow: m.snow !== false, platform: m.platform === 'app' ? 'app' : 'web', geo: m.geo || 'off', noBack: !!m.noBack });
    setLang(m.lang);
    document.documentElement.lang = m.lang === 'en' ? 'en' : 'uz';
    if (m.top) document.documentElement.style.setProperty('--top', `${m.top}px`);
    if (m.bottom) document.documentElement.style.setProperty('--bottom', `${m.bottom}px`);
    open();
  }
  if (m.t === 'here') {
    S.here = { lat: m.lat, lng: m.lng, accuracy: m.accuracy ?? 50, heading: m.heading, kmh: m.speed > 0 ? m.speed * 3.6 : 0 };
    S.hereAt = Date.now();
    S.geo = 'on';
    if (S.me) refresh(1.3);
  }
  if (m.t === 'geo') {
    S.geo = m.state;
    if (m.state !== 'on') S.here = null;
    if (ready) drawDock();
  }
  if (m.t === 'share') {
    const first = m.sharing && !S.me?.sharing;
    clearTimeout(share.timer);
    S.busy = false;
    S.geo = m.geo;
    if (S.me) Object.assign(S.me, { sharing: m.sharing, asked: true });
    if (!m.sharing) S.here = null;
    if (m.error) toast(t('Saqlanmadi. Qayta urinib ko‘ring'));
    refresh(1);
    if (first) S.lookAtMe = true;
  }
  if (S.lookAtMe && ready && list.some((p) => p.mine)) {
    S.lookAtMe = false;
    fitAll(1400, true);
  }
});

if (standalone) import('./demo.js').then((d) => d.default()).then(() => send({ t: 'ready' }));
else send({ t: 'ready' });
