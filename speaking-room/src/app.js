import { io } from 'socket.io-client';
import { call, onHost, send } from './host.js';
import { setLang, t } from './i18n.js';
import { icon } from './icons.js';
import { Link, Media } from './rtc.js';
import { question } from './topics.js';
import { bless, canPick, hush, isBlocked, playing, revive, sample, speaker, voice, whenBlocked } from './voices.js';
import FOUND from './sounds/complete.wav';
import TICK from './sounds/pick.wav';

/* ------------------------------------------------------------- small tools */

const $ = (s) => document.querySelector(s);
/** h('div.class', { props }, ...children) */
function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (name === 'button') el.type = 'button';
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const s in v) el.style.setProperty(s, v[s]);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(Boolean));
const haptic = (k = 'tap') => send({ t: 'haptic', k });
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const initials = (n) => n.split(/\s+/).slice(0, 2).map((w) => [...w][0] || '').join('').toUpperCase();
/** Every person keeps one of six colours: ink, light, and the wall behind them in a room. */
const HUES = [['#2447d8', '#e2e9ff', '#3457e6'], ['#0a6d66', '#cff3ec', '#0c7a77'], ['#a03c14', '#ffe3d3', '#b04a22'], ['#6b33cc', '#ecdfff', '#7140d2'], ['#a51f58', '#ffdcea', '#b53068'], ['#0a5a86', '#cfeeff', '#0d74a6']];
const hue = (id) => HUES[id % HUES.length];
function face(p, big) {
  const [ink, bg] = hue(p.id);
  const el = h('span.face', { style: { '--ink': ink, '--bg': bg } }, h('b', { 'aria-hidden': 'true' }, initials(p.name)));
  if (p.photo) {
    const src = /^https?:/.test(p.photo) ? p.photo : `/${p.photo.includes('/') ? p.photo.replace(/^\//, '') : `uploads/students/${p.photo}`}`;
    el.append(h('img', { src, alt: '', draggable: false, onerror: (e) => e.target.remove() }));
  }
  if (big) el.classList.add('big');
  return el;
}

let audio = null;
const sounds = {};
/** Called inside a tap: phones only play sound afterwards. */
function wake() {
  audio ||= new (window.AudioContext || window.webkitAudioContext)();
  audio.resume();
  bless(audio);
  for (const [k, url] of [['found', FOUND], ['tick', TICK]])
    sounds[k] ||= fetch(url).then((r) => r.arrayBuffer()).then((b) => audio.decodeAudioData(b)).catch(() => null);
}
async function chime(k, volume = 0.5) {
  const b = await sounds[k];
  if (!b || !audio) return;
  const s = audio.createBufferSource();
  const g = audio.createGain();
  g.gain.value = volume;
  s.buffer = b;
  s.connect(g).connect(audio.destination);
  s.start();
}

function toast(text, kind = '') {
  const box = $('#toasts');
  if (box.children.length > 1) box.firstChild.remove();
  const el = h(`div.toast${kind && `.${kind}`}`, {}, text);
  box.append(el);
  setTimeout(() => {
    el.classList.add('bye');
    setTimeout(() => el.remove(), 250);
  }, 2800);
}

/* ------------------------------------------------------------------- state */

const cid = Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36)).join('');
const S = {
  screen: '', me: 0, platform: 'web', gender: null, lobby: { online: 0, talking: 0, waiting: {} },
  size: 2, want: 'any', mic: true, cam: false, room: null, endAt: 0, startAt: 0, canStartAt: 0, since: 0, met: new Map(), busy: false,
};
try {
  const kept = JSON.parse(localStorage.speaking || '{}');
  if ([2, 3, 4, 5].includes(kept.size)) S.size = kept.size;
  if (['any', 'male', 'female'].includes(kept.want)) S.want = kept.want;
  S.micId = String(kept.micId || '');
  S.outId = String(kept.outId || '');
} catch { /* private mode */ }
const keep = () => {
  try {
    localStorage.speaking = JSON.stringify({ size: S.size, want: S.want, micId: S.micId, outId: S.outId });
  } catch { /* private mode */ }
};

const media = new Media();
media.mic = S.micId || '';
if (S.outId && canPick()) speaker(S.outId);
let sock = null;
const link = new Link({
  media,
  send: (to, c, data) => sock?.emit('signal', { to, cid: c, data }),
  onStream: (p, kind) => (kind === 'audio' ? voice(p.id, p.voice) : tiles.get(p.id)?.attach(p.stream)),
  onLink: (p) => tiles.get(p.id)?.linked(p.up),
  onGone: hush,
});

/* ------------------------------------------------------------------ socket */

function connect() {
  sock?.removeAllListeners();
  sock?.disconnect();
  sock = io('/speaking', {
    transports: ['websocket'], forceNew: true, reconnectionDelayMax: 4000,
    auth: async (cb) => {
      try {
        const r = await call('POST', '/speaking/ticket');
        link.ice = r.ice;
        cb({ ticket: r.ticket, cid });
      } catch (e) {
        if (e.status === 403) check();
        cb({ cid });
      }
    },
  });
  sock.on('hello', (m) => {
    S.me = link.me = m.me;
    S.name = m.name;
    S.photo = m.photo;
    offline(false);
    if (['', 'wait', 'failed'].includes(S.screen)) lobby();
    if (S.owed && Date.now() - S.owed < 20_000 && media.audio) find();
  });
  sock.on('state', onState);
  sock.on('lobby', (l) => {
    S.lobby = l;
    paint.lobby?.();
  });
  sock.on('signal', (m) => link.hear(m));
  sock.on('refused', ({ reason }) => {
    if (reason === 'ticket') setTimeout(() => S.screen !== 'shut' && sock?.connect(), 2500);
    else if (reason === 'gender') welcome();
    else if (reason !== 'bad') shut(reason);
  });
  sock.on('disconnect', () => S.screen !== 'shut' && offline(true));
  sock.on('connect_error', () => S.screen !== 'shut' && offline(true));
}

let offlineTimer = 0;
function offline(on) {
  if (!on) {
    clearTimeout(offlineTimer);
    offlineTimer = 0;
    document.body.classList.remove('offline');
    return;
  }
  // Every failed attempt comes here: the first one counts.
  offlineTimer ||= setTimeout(() => {
    if (['', 'wait'].includes(S.screen)) note('failed', 'sound', 'Ulanib bo‘lmadi', 'Internetni tekshirib, qayta urinib ko‘ring.', [['Qayta urinish', boot]]);
    else document.body.classList.add('offline');
  }, 1800);
}

/** Is the section open for this student? */
async function check() {
  try {
    const me = await call('GET', '/speaking/me');
    S.gender = me.gender;
    if (!me.open) shut('off');
    else if (me.blocked) shut('blocked');
    else return me;
  } catch (e) {
    if (S.screen === 'wait' || S.screen === '') note('failed', 'sound', 'Ulanib bo‘lmadi', 'Internetni tekshirib, qayta urinib ko‘ring.', [['Qayta urinish', boot]]);
  }
  return null;
}

function onState(s) {
  const was = S.room;
  if (s.status === 'idle') {
    if (!was) return;
    S.room = null;
    link.stop();
    closeSheet();
    const live = was.status === 'live';
    // No reason given: the server started anew while we were away.
    if (live) ended(s.ended || { reason: 'server', seconds: Math.round((Date.now() - S.since) / 1000) });
    else if (S.busy === 'again') S.busy = false;
    else {
      stopMedia();
      lobby();
    }
    return;
  }
  const r = { ...s.room, status: s.status };
  const now = Date.now();
  S.room = r;
  S.canStartAt = r.canStartIn === null ? 0 : now + r.canStartIn;
  if (r.status === 'live') {
    S.startAt = now + r.startsIn;
    S.endAt = now + r.endsIn;
  }
  const others = r.members.filter((m) => m.id !== S.me);
  const same = was?.id === r.id;
  if (!media.audio) return comeBack(r);
  if (same) {
    for (const m of others) if (!was.members.some((o) => o.id === m.id)) {
      chime('tick');
      haptic();
      if (was.status === 'live') toast(t('{name} qo‘shildi', { name: m.name }));
    }
    if (was.status === 'live') for (const o of was.members) if (o.id !== S.me && !others.some((m) => m.id === o.id)) toast(t('{name} chiqib ketdi', { name: o.name }));
  }
  if (r.status === 'waiting') {
    if (S.screen !== 'search') search();
    else paint.search();
    return;
  }
  if (was?.status !== 'live') {
    S.met = new Map();
    S.since = S.startAt;
    chime('found', 0.45);
    haptic('success');
  }
  for (const m of others) S.met.set(m.id, m);
  link.open = true;
  link.sync(others);
  if (S.screen === 'room') paint.room();
  else if (S.startAt - now > 400) {
    if (S.screen !== 'search') search();
    paint.search();
    clearTimeout(S.enter);
    S.enter = setTimeout(() => S.room?.status === 'live' && S.screen !== 'room' && room(), S.startAt - now);
  } else room();
}

/** The page was opened again during a talk: the microphone and sound need a tap first. */
function comeBack(r) {
  if (r.status === 'waiting') return sock.emit('leave');
  if (S.screen === 'back') return;
  note('back', 'sound', 'Suhbatingiz davom etmoqda', 'Sheriklaringiz sizni kutyapti.', [
    ['Suhbatga qaytish', async () => {
      wake();
      if (!(await openMedia())) return;
      if (S.room) onState({ status: 'live', room: { ...S.room, startsIn: 0, endsIn: S.endAt - Date.now() } });
    }],
    ['Chiqish', () => sock.emit('leave')],
  ]);
}

/* ------------------------------------------------------------------- media */

async function openMedia() {
  try {
    const cam = await media.open(S.cam);
    if (!cam) {
      S.cam = false;
      toast(t('Kamera ochilmadi, ovoz bilan davom etasiz'), 'warn');
    }
    media.audio.enabled = S.mic;
    media.audio.onended = async () => {
      // Taken by a phone call or an unplugged headset.
      if (!S.room) return;
      media.stream.removeTrack(media.audio);
      media.audio = null;
      if (await openMedia()) link.tracks();
    };
    meter.listen(media.audio);
    return true;
  } catch (e) {
    const app = S.platform === 'app';
    if (e.name === 'Unsupported') sheet(ask('mic', 'Bu brauzerda ovozli suhbat ishlamaydi', 'Chrome yoki Safari’ning yangi versiyasida oching.'));
    else if (['NotFoundError', 'OverconstrainedError'].includes(e.name)) sheet(ask('micOff', 'Mikrofon topilmadi', 'Quloqchin yoki mikrofonni ulab, qayta urinib ko‘ring.'));
    else sheet(ask('micOff', 'Mikrofonga ruxsat kerak', app ? 'Gaplashish uchun mikrofonga ruxsat bering, keyin qayta urinib ko‘ring.' : 'Brauzer manzil satridagi qulf belgisini bosib, mikrofonga ruxsat bering.', app && ['Sozlamalarni ochish', () => send({ t: 'settings' })]));
    return false;
  }
}
const ask = (ic, title, text, extra) => [
  h('span.badge', {}, icon(ic, 28)), h('h2', {}, t(title)), h('p', {}, t(text)),
  extra && h('button.btn', { onclick: extra[1] }, t(extra[0])),
  h(`button.btn${extra ? '.quiet' : ''}`, { onclick: closeSheet }, t('Yopish')),
];

function stopMedia() {
  hush();
  media.close();
  meter.stop();
}

/** My own voice: the waves around my picture and the bar in the sound settings. */
const meter = {
  node: null, src: null, buf: new Float32Array(1024),
  listen(track) {
    if (!audio) return;
    this.stop();
    this.node = audio.createAnalyser();
    this.node.fftSize = 1024;
    this.src = audio.createMediaStreamSource(new MediaStream([track]));
    this.src.connect(this.node);
  },
  /** 0 to about 1; null when nothing can be measured. */
  level() {
    if (!this.node || audio.state !== 'running') return null;
    this.node.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    return Math.sqrt(sum / this.buf.length);
  },
  stop() {
    this.src?.disconnect();
    this.node = this.src = null;
  },
};
/** Loudness as the eye expects it: speech fills most of the range. */
const seen = (v) => Math.min(1, Math.sqrt(Math.max(0, v - 0.006)) * 2.1);

/** Which microphone, which speaker, and whether they work. */
async function soundSheet() {
  haptic();
  wake();
  const borrowed = !S.room;
  try {
    await media.open(false);
  } catch {
    return openMedia();
  }
  media.audio.enabled = true;
  meter.listen(media.audio);
  const bar = h('i');
  const lists = h('div.lists');
  const timer = setInterval(() => bar.style.setProperty('transform', `scaleX(${seen(meter.level() || 0).toFixed(3)})`), 70);
  const fill = async () => {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const rows = (kind) => all.filter((d) => d.kind === kind && d.label && d.deviceId !== 'communications')
      .map((d) => ({ v: d.deviceId === 'default' ? '' : d.deviceId, view: h('b', {}, d.deviceId === 'default' ? t('Tizim tanlagani') : d.label.replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/, '')) }));
    const mics = rows('audioinput');
    const outs = canPick() ? rows('audiooutput') : [];
    const now = (list, id) => (list.some((d) => d.v === id) ? id : list.some((d) => d.v === '') ? '' : list[0]?.v);
    put(lists,
      mics.length > 1 && choice(t('Mikrofon'), mics, () => now(mics, S.micId || (mics.some((d) => d.v === '') ? '' : media.audio?.getSettings().deviceId)), async (v) => {
        try {
          await media.useMic(v);
          S.micId = v;
          keep();
        } catch {
          toast(t('Bu mikrofon ochilmadi'), 'warn');
          await media.useMic(S.micId || '').catch(() => {});
        }
        if (!media.audio) return;
        media.audio.enabled = true;
        meter.listen(media.audio);
        link.tracks();
      }),
      outs.length > 1 && choice(t('Karnay'), outs, () => now(outs, S.outId || ''), (v) => {
        S.outId = v;
        keep();
        speaker(v).then(() => sample(FOUND));
      }));
  };
  await fill();
  sheet([
    h('h2', {}, t('Ovoz sozlamalari')),
    h('div.level', { 'aria-hidden': 'true' }, icon('mic', 20), h('span', {}, bar)),
    h('p.fine', {}, t('Gapirib ko‘ring: chiziq qimirlasa, mikrofon ishlayapti.')),
    lists,
    h('button.btn.soft', { onclick: () => sample(FOUND) }, icon('sound', 20), t('Sinov ovozini eshitish')),
    h('button.btn', { onclick: closeSheet }, t('Tayyor')),
  ], false, () => {
    clearInterval(timer);
    S.quiet = 0;
    if (borrowed && !S.room) stopMedia();
    else if (media.audio) media.audio.enabled = S.mic;
  });
}

async function toggleMic() {
  S.mic = !S.mic;
  if (media.audio) media.audio.enabled = S.mic;
  haptic();
  sock?.emit('media', { mic: S.mic });
  paint[S.screen]?.();
}
async function toggleCam() {
  if (S.camBusy) return;
  S.camBusy = true;
  haptic();
  const want = !S.cam;
  let ok = true;
  // In the lobby it is only a choice: the camera opens when the search begins.
  if (S.room) ok = await media.camera(want);
  S.camBusy = false;
  if (!ok) toast(t('Kamera ochilmadi, ovoz bilan davom etasiz'), 'warn');
  S.cam = want && ok;
  if (S.room) {
    link.tracks();
    sock?.emit('media', { cam: S.cam });
  }
  paint[S.screen]?.();
}
async function flipCam() {
  if (S.camBusy || !S.cam) return;
  S.camBusy = true;
  const ok = await media.flip();
  S.camBusy = false;
  if (!ok) S.cam = false;
  link.tracks();
  sock?.emit('media', { cam: S.cam });
  paint.room?.();
}

/* ----------------------------------------------------------------- screens */

const paint = {};
function show(name, ...kids) {
  S.screen = name;
  document.body.dataset.screen = name;
  // Every screen stands on the blue room: the phone's status bar is white.
  send({ t: 'screen', dark: true });
  for (const k in paint) delete paint[k];
  tiles.clear();
  put($('#toasts'));
  put($('#app'), kids);
}

const svg = (cls, box, inner) => {
  const el = h(`i.${cls}`, { 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="${box}">${inner}</svg>`;
  return el;
};
/** An armchair from above, its back away from the table. */
const chair = () => svg('chair', '0 0 60 60', '<path class="rest" d="M5 23a7 7 0 0114 0h22a7 7 0 0114 0v10c0 15-10 24-25 24S5 48 5 33z"/><rect class="seatpad" x="14" y="8" width="32" height="37" rx="12"/>');
/** A small round table with n seats, for the choice of a room. */
const seatsOf = (n) => svg('mini', '0 0 28 28', `<circle cx="14" cy="14" r="5.500"/>${Array.from({ length: n }, (_, i) => {
  const a = Math.PI / 2 + (i / n) * Math.PI * 2;
  return `<circle cx="${(14 + Math.cos(a) * 10.5).toFixed(2)}" cy="${(14 + Math.sin(a) * 10.5).toFixed(2)}" r="2.900"/>`;
}).join('')}`);

/** The table from above: my chair is always at the bottom. */
function table() {
  const mid = h('div.mid');
  const seats = [0, 1, 2, 3, 4].map((i) => h('div.seat', { style: { '--i': i } }, chair(), h('div.sit')));
  const el = h('div.table', {}, h('i.call'), h('i.call'), h('div.top'), seats, mid);
  const who = [];
  return {
    el, mid,
    set(size, people) {
      el.dataset.size = size;
      seats.forEach((s, i) => {
        const a = Math.PI / 2 + (i / size) * Math.PI * 2;
        const fresh = i < size && s.classList.contains('out');
        s.style.setProperty('--x', Math.cos(a).toFixed(4));
        s.style.setProperty('--y', Math.sin(a).toFixed(4));
        s.style.setProperty('--r', `${(a * 180) / Math.PI - 90}deg`);
        s.classList.toggle('up', Math.sin(a) < -0.2);
        // A new chair appears at its place instead of crossing the table.
        if (fresh) void s.offsetWidth;
        s.classList.toggle('out', i >= size);
        const p = people[i];
        const k = p ? `${p.id}${p.photo}${p.label}` : '';
        if (who[i] === k) return;
        who[i] = k;
        s.classList.toggle('taken', !!p);
        if (p) s.style.setProperty('--wood', hue(p.id)[1]);
        put(s.lastChild, p && [face(p), h('span.nm', {}, p.label || p.name), p.branch && h('span.br', {}, p.branch)]);
      });
    },
  };
}
const self = () => ({ id: S.me, name: S.name || t('Siz'), photo: S.photo, label: t('Siz') });

const bar = (...right) => h('header.bar', {}, h('button.round.back', { onclick: goBack, 'aria-label': t('Orqaga') }, icon('back')), h('h1', {}, 'Speaking'), right);
const pill = () => h('span.pill', {}, h('i'), h('span'));

/** One of several answers; arrow keys move between them. */
function choice(label, options, get, set, seg) {
  const id = `c${Math.random().toString(36).slice(2, 7)}`;
  const box = h(`div.choice${seg ? '.seg' : ''}`, { role: 'radiogroup', 'aria-labelledby': id });
  const all = options.map((o, i) =>
    h('button.opt', {
      role: 'radio',
      onclick: () => {
        haptic();
        set(o.v);
        refresh();
      },
      onkeydown: (e) => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        const to = all[(i + d + all.length) % all.length];
        to.focus();
        to.click();
      },
    }, o.view));
  const refresh = () => all.forEach((b, i) => {
    const on = options[i].v === get();
    b.setAttribute('aria-checked', on);
    b.tabIndex = on || (get() === null && !i) ? 0 : -1;
    if (on) box.style.setProperty('--at', i);
  });
  box.style.setProperty('--n', all.length);
  put(box, seg && h('i.thumb'), all);
  refresh();
  return h('section.ask', {}, h('h2', { id }, label), box);
}

const toggle = (kind, get, fn) => {
  const el = h('button.tog', { onclick: fn, role: 'switch' });
  const refresh = () => {
    const on = get();
    el.setAttribute('aria-checked', on);
    put(el, icon(kind === 'mic' ? (on ? 'mic' : 'micOff') : on ? 'cam' : 'camOff'), h('span', {}, h('b', {}, t(kind === 'mic' ? 'Mikrofon' : 'Kamera')), h('small', {}, t(on ? 'yoqilgan' : 'o‘chiq'))));
  };
  refresh();
  return [el, refresh];
};

function lobby() {
  const tb = table();
  const online = pill();
  const waits = {};
  const [mic, micR] = toggle('mic', () => S.mic, toggleMic);
  const [cam, camR] = toggle('cam', () => S.cam, toggleCam);
  const go = h('button.btn.go', { onclick: begin }, t('Sherik topish'));
  show(
    'lobby', bar(online),
    h('main.lobby', {},
      h('div.stage', {}, tb.el, h('p.sub', {}, t('Turli filial o‘quvchilari tasodifan birlashtiriladi'))),
      h('div.panel', {},
        choice(t('Necha kishi bo‘lib gaplashasiz?'), [2, 3, 4, 5].map((n) => ({ v: n, view: [h('span', {}, seatsOf(n), h('b.num', {}, String(n))), (waits[n] = h('small'))] })), () => S.size, (v) => {
          S.size = v;
          keep();
          paint.lobby();
        }, true),
        choice(t('Kim bilan?'), [['any', 'Farqi yo‘q'], ['female', 'Qizlar'], ['male', 'O‘g‘il bolalar']].map(([v, l]) => ({ v, view: h('b', {}, t(l)) })), () => S.want, (v) => {
          S.want = v;
          keep();
        }, true),
        h('div.togs', {}, mic, cam, h('button.tune', { onclick: soundSheet, 'aria-label': t('Ovoz sozlamalari'), title: t('Ovoz sozlamalari') }, icon('tune'))),
        h('div.foot', {}, go))),
  );
  put(tb.mid, h('b.num', {}, '15'), h('span', {}, t('daqiqa')));
  paint.lobby = () => {
    tb.set(S.size, [self()]);
    online.lastChild.textContent = t('{n} onlayn', { n: S.lobby.online || 1 });
    for (const n in waits) {
      const w = S.lobby.waiting?.[n] || 0;
      waits[n].textContent = w ? t('{n} kutmoqda', { n: w }) : t('kishi');
      waits[n].classList.toggle('hot', w > 0);
    }
    micR();
    camR();
    go.disabled = !!S.busy;
    put(go, S.busy ? [h('i.spin'), t('Ulanmoqda…')] : t('Sherik topish'));
  };
  paint.lobby();
}

async function begin() {
  if (S.busy) return;
  wake();
  if (!S.gender) return welcome();
  S.busy = true;
  paint[S.screen]?.();
  const ok = await openMedia();
  S.busy = false;
  paint[S.screen]?.();
  if (!ok) return;
  haptic();
  // The connection dropped meanwhile: the search begins as soon as it is back.
  if (sock?.connected) find();
  else S.owed = Date.now();
}
const find = () => {
  S.owed = 0;
  sock.emit('find', { size: S.size, want: S.want, mic: S.mic, cam: S.cam });
};

function search() {
  const tb = table();
  const online = pill();
  const head = h('h2');
  const text = h('p');
  const now = h('button.btn', { onclick: () => sock.emit('start') }, t('Hozir boshlash'));
  const wider = h('button.btn.soft', {
    onclick: () => {
      S.want = 'any';
      keep();
      // The old place is given up inside the same request.
      S.busy = 'again';
      sock.emit('find', { size: S.size, want: 'any', mic: S.mic, cam: S.cam });
      setTimeout(() => (S.busy = false), 1500);
    },
  }, t('Kim bilan gaplashishni kengaytirish'));
  const cancel = h('button.btn.quiet', { onclick: () => sock.emit('leave') }, t('Bekor qilish'));
  const began = Date.now();
  show('search', bar(online), h('main.search', {}, tb.el, h('div.words', { 'aria-live': 'polite' }, head, text), h('div.foot', {}, now, wider, cancel)));
  paint.search = () => {
    const r = S.room;
    if (!r) return;
    const live = r.status === 'live';
    const others = r.members.filter((m) => m.id !== S.me);
    const mine = r.members.find((m) => m.id === S.me);
    S.name = mine?.name;
    S.photo = mine?.photo;
    document.body.classList.toggle('met', live);
    tb.set(live ? r.members.length : r.size, [self(), ...others]);
    const wait = Math.floor((Date.now() - began) / 1000);
    put(tb.mid, live ? icon('check', 40) : [h('b.num', {}, `${r.members.length}/${r.size}`), h('span.tab', {}, clock(wait))]);
    head.textContent = live ? t('Topildi!') : t(r.size === 2 ? 'Sherik qidirilmoqda' : 'Sheriklar qidirilmoqda');
    text.textContent = live ? '' : others.length ? t('Hozircha {n} kishi topildi. Qolganlarni kutyapmiz.', { n: others.length }) : t('Hozir siz birinchisiz. Kimdir qo‘shilishi bilan ulaymiz, sahifani yopmang.');
    online.lastChild.textContent = t('{n} onlayn', { n: S.lobby.online || 1 });
    now.hidden = live || !S.canStartAt || Date.now() < S.canStartAt;
    wider.hidden = live || S.want === 'any' || wait < 15;
    cancel.hidden = live;
  };
  paint.lobby = paint.search;
  paint.search();
}

/* The room */

const tiles = new Map();
function tile(m, mine) {
  const video = h('video', { autoplay: true, playsInline: true, muted: true });
  video.setAttribute('playsinline', '');
  video.setAttribute('muted', '');
  const mute = h('span.mute', {}, icon('micOff', 16));
  const status = h('span.status');
  const el = h(`div.tile${mine ? '.mine' : ''}`, { style: { '--ink': hue(m.id)[0], '--bg': hue(m.id)[1], '--wall': hue(m.id)[2] } }, h('div.who', {}, h('i.wave'), h('i.wave'), face(m, true)), video, h('div.plate', {}, mute, h('b', {}, mine ? t('Siz') : m.name), !mine && m.branch && h('small', {}, m.branch)), status);
  let up = mine;
  let downAt = Date.now();
  let now = m;
  const draw = () => {
    el.classList.toggle('cam', now.cam && up);
    el.classList.toggle('muted', !now.mic);
    status.textContent = now.lost ? t('Aloqa uzildi, kutyapmiz…') : up ? '' : t(Date.now() - downAt > 12_000 ? 'Aloqa o‘rnatilmayapti, urinyapmiz. Boshqa internetni sinab ko‘ring' : 'Ulanmoqda…');
    el.classList.toggle('off', now.lost || !up);
  };
  const api = {
    el,
    attach(stream) {
      if (video.srcObject !== stream) video.srcObject = stream;
      video.play().catch(() => {});
    },
    play: () => video.play().catch(() => {}),
    draw,
    linked(v) {
      if (up && !v) downAt = Date.now();
      up = v;
      draw();
    },
    set(v) {
      now = v;
      draw();
    },
    loud(v) {
      el.style.setProperty('--v', v.toFixed(2));
      el.classList.toggle('loud', v > 0.12);
    },
  };
  draw();
  return api;
}

function room() {
  document.body.classList.remove('met');
  const grid = h('div.grid');
  const time = h('span.time', { role: 'timer' });
  const topic = h('small');
  const q = h('p');
  const btn = (k, label, fn, cls = '') => h(`button.ctl${cls}`, { onclick: fn, 'aria-label': t(label), title: t(label) }, icon(k, 24));
  const mic = btn('mic', 'Mikrofonni o‘chirish', toggleMic);
  const cam = btn('cam', 'Kamerani yoqish', toggleCam);
  const flip = btn('flip', 'Kamerani almashtirish', flipCam);
  const unmute = h('button.btn.tell', { hidden: !isBlocked(), onclick: () => (wake(), revive()) }, icon('sound'), t('Ovozni yoqish uchun bosing'));
  const silent = h('button.btn.tell', { hidden: true, onclick: () => ((silent.hidden = true), soundSheet()) }, icon('micOff'), t('Mikrofoningizdan ovoz kelmayapti. Tekshirish'));
  show(
    'room',
    h('main.room', {},
      h('header', {}, time, h('button.flag', { onclick: () => report() }, icon('flag', 18), t('Shikoyat qilish')), h('button.round.gear', { onclick: soundSheet, 'aria-label': t('Ovoz sozlamalari'), title: t('Ovoz sozlamalari') }, icon('tune'))),
      grid, h('div.tells', {}, unmute, silent),
      h('div.side', {},
        h('section.card', {}, h('div', { 'aria-live': 'polite' }, topic, q), h('button.more', { onclick: () => (haptic(), sock.emit('topic')), title: t('Keyingi savol') }, h('span', {}, t('Keyingi savol')), icon('next', 20))),
        h('div.ctls', {}, mic, cam, flip, btn('leave', 'Suhbatdan chiqish', askLeave, '.end')))),
  );
  S.quiet = 0;
  S.told = false;
  paint.sound = (blocked) => (unmute.hidden = !blocked);
  paint.silent = () => (silent.hidden = false);
  setTimeout(tell, 9000);
  let warned = S.endAt - Date.now() < 118_000;
  let asked = -1;
  const swap = (b, on, k, off, l1, l2) => {
    if (b.dataset.on === String(on)) return;
    b.dataset.on = on;
    b.classList.toggle('no', !on);
    put(b, icon(on ? k : off, 24));
    b.title = t(on ? l1 : l2);
    b.setAttribute('aria-label', b.title);
  };
  paint.room = () => {
    const r = S.room;
    if (!r) return;
    const list = [...r.members].sort((a, b) => (a.id === S.me) - (b.id === S.me));
    for (const [id, x] of tiles) if (!list.some((m) => m.id === id)) {
      x.el.remove();
      tiles.delete(id);
    }
    for (const m of list) {
      const mine = m.id === S.me;
      if (!tiles.has(m.id)) {
        const x = tile(m, mine);
        tiles.set(m.id, x);
        const me = tiles.get(S.me)?.el;
        if (me && !mine) grid.insertBefore(x.el, me);
        else grid.append(x.el);
        const p = link.peers.get(m.id);
        if (mine) x.attach(media.stream);
        else if (p) {
          x.linked(p.up);
          x.attach(p.stream);
          if (p.voice.getTracks().length) voice(p.id, p.voice);
        }
      }
      tiles.get(m.id).set(mine ? { ...m, mic: S.mic, cam: S.cam, lost: false } : m);
    }
    const me = tiles.get(S.me);
    me?.el.classList.toggle('front', media.facing === 'user');
    if (S.cam) me?.play();
    grid.dataset.n = list.length;
    swap(mic, S.mic, 'mic', 'micOff', 'Mikrofonni o‘chirish', 'Mikrofonni yoqish');
    swap(cam, S.cam, 'cam', 'camOff', 'Kamerani o‘chirish', 'Kamerani yoqish');
    flip.hidden = !S.cam || !matchMedia('(pointer: coarse)').matches;
    if (asked !== r.topic) {
      asked = r.topic;
      const x = question(r.topic);
      topic.textContent = x.topic;
      q.textContent = x.text;
      q.classList.remove('in');
      void q.offsetWidth;
      q.classList.add('in');
    }
    paint.tick();
  };
  paint.tick = () => {
    tiles.forEach((x) => x.draw());
    const left = Math.max(0, Math.ceil((S.endAt - Date.now()) / 1000));
    time.textContent = clock(Math.min(900, left));
    time.classList.toggle('late', left <= 120);
    if (!warned && left <= 120) {
      warned = true;
      toast(t('2 daqiqa qoldi'));
      haptic();
    }
  };
  paint.room();
}

setInterval(() => {
  if (S.screen === 'room') paint.tick?.();
  else if (S.screen === 'search') paint.search?.();
}, 500);
setInterval(() => {
  if (S.screen !== 'room') return;
  const own = meter.level();
  for (const [id, x] of tiles) x.loud(id === S.me ? (S.mic && own ? seen(own) : 0) : seen(link.peers.get(id)?.level() || 0));
  // A live microphone is never exactly silent; a wrong or virtual one is.
  if (!S.mic || own === null || own > 1e-6 || $('#over').firstChild) S.quiet = 0;
  else if (!S.quiet) S.quiet = Date.now();
  else if (!S.told && Date.now() - S.quiet > 9000) {
    S.told = true;
    paint.silent?.();
    tell();
  }
}, 110);

whenBlocked((on) => {
  paint.sound?.(on);
  if (on) tell();
});
setInterval(() => S.screen === 'room' && revive(), 2000);
document.addEventListener('pointerdown', () => S.screen === 'room' && (audio?.resume(), revive()), true);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && S.screen === 'room' && (audio?.resume(), revive()));

/** One line for the server's log: how each connection runs. No sound and no words. */
async function tell() {
  if (S.screen !== 'room') return;
  const links = await Promise.all([...link.peers.values()].map(async (p) => ({ ...(await p.about()), playing: playing(p.id) })));
  sock?.emit('diag', { links, mic: S.mic, silent: !!S.told });
}

function ended({ reason, seconds }) {
  document.body.classList.remove('met');
  const mine = reason === 'left';
  const title = { time: '15 daqiqa tugadi', alone: 'Sherigingiz chiqib ketdi', left: 'Siz suhbatdan chiqdingiz', closed: 'Administrator xonani yopdi', server: 'Aloqa uzilib qoldi' }[reason];
  if (!title) return stopMedia();
  if (S.busy === 'next') {
    S.busy = false;
    return begin();
  }
  stopMedia();
  if (!mine) chime('found', 0.3);
  const s = Math.max(0, Math.min(900, seconds || 0));
  const met = [...S.met.values()];
  const tb = table();
  show(
    'ended', bar(),
    h('main.ended', {},
      h('div.stage', {}, h('h2', {}, t(title)), tb.el),
      h('div.panel', {},
        met.length > 0 && h('section.with', {}, h('h3', {}, t('Suhbatdoshlaringiz')),
          met.map((m) => h('div.row', {}, face(m), h('div', {}, h('b', {}, m.name), m.branch && h('small', {}, m.branch)), h('button.round.flagged', { onclick: () => report(m), 'aria-label': `${t('Shikoyat qilish')}: ${m.name}`, title: t('Shikoyat qilish') }, icon('flag', 20))))),
        h('div.foot', {}, h('button.btn', { onclick: begin }, t('Yana sherik topish')), h('button.btn.quiet', { onclick: lobby }, t('Sozlamalarga qaytish'))))),
  );
  tb.set(Math.max(2, Math.min(5, met.length + 1)), [self(), ...met.slice(0, 4).map((m) => ({ ...m, branch: '' }))]);
  put(tb.mid, h('b.num', { 'aria-label': s >= 60 ? t('{m} daqiqa {s} soniya gaplashdingiz', { m: Math.floor(s / 60), s: s % 60 }) : t('{s} soniya gaplashdingiz', { s }) }, clock(s)), h('span', {}, t('gaplashdingiz')));
}

/** A full-page message with what to do next. */
function note(name, ic, title, text, buttons) {
  show(name, bar(), h('main.note', { role: 'alert' }, h('span.badge', {}, icon(ic, 30)), h('h2', {}, t(title)), h('p', {}, t(text)), h('div.foot', {}, buttons.map(([l, fn], i) => h(`button.btn${i ? '.quiet' : ''}`, { onclick: fn }, t(l))))));
}

function shut(reason) {
  S.room = null;
  link.stop();
  stopMedia();
  closeSheet();
  document.body.classList.remove('met');
  offline(false);
  if (reason === 'elsewhere') note('shut', 'sound', 'Speaking boshqa oynada ochildi', 'Bir vaqtda faqat bitta joyda gaplashish mumkin.', [['Shu yerda ochish', boot]]);
  else if (reason === 'blocked') note('shut', 'lock', 'Sizga bu bo‘lim yopilgan', 'Savol bo‘lsa, markaz administratoriga murojaat qiling.', [['Orqaga', leave]]);
  else note('shut', 'lock', 'Speaking hozir yopiq', 'Markazingiz bu bo‘limni vaqtincha o‘chirib qo‘ygan.', [['Tekshirish', boot], ['Orqaga', leave]]);
}

/* ------------------------------------------------------------------ sheets */

let back = null;
let done = null;
function sheet(kids, fixed, onclose) {
  done?.();
  done = onclose;
  back = document.activeElement;
  const box = h('div.sheet', { role: 'dialog', 'aria-modal': 'true', tabIndex: -1 }, kids);
  put($('#over'), h('div.veil', { onclick: (e) => e.target === e.currentTarget && !fixed && closeSheet() }, box));
  $('#app').inert = true;
  box.focus();
}
function closeSheet() {
  if (!$('#over').firstChild) return false;
  put($('#over'));
  $('#app').inert = false;
  done?.();
  done = null;
  back?.focus?.();
  return true;
}
document.addEventListener('keydown', (e) => e.key === 'Escape' && !$('#over .fixed') && closeSheet());

function welcome() {
  let gender = null;
  const ok = h('button.btn', {
    disabled: true,
    onclick: async () => {
      ok.disabled = true;
      try {
        S.gender = (await call('PUT', '/speaking/me', { gender })).gender;
        haptic('success');
        closeSheet();
      } catch (e) {
        if (e.status === 403 && (await check())?.gender) return closeSheet();
        ok.disabled = false;
        toast(t('Saqlab bo‘lmadi, qayta urinib ko‘ring'), 'warn');
      }
    },
  }, t('Roziman, boshlash'));
  sheet([
    h('i.fixed', { hidden: true }),
    h('h2', {}, t('Speaking xonasiga xush kelibsiz')),
    h('p', {}, t('Markazingizning boshqa o‘quvchilari bilan 15 daqiqagacha inglizcha gaplashasiz.')),
    h('ul', {}, [['heart', 'Hurmat bilan gaplashing. Qo‘pollik uchun bo‘limdan chiqarilasiz.'], ['lock', 'Telefon raqam va manzilingizni aytmang.'], ['flag', 'Yoqmagan holatda bayroqcha tugmasini bosing: administrator ko‘radi.']].map(([k, s]) => h('li', {}, icon(k, 20), h('span', {}, t(s))))),
    choice(t('Siz kimsiz?'), [['female', 'Qiz bola'], ['male', 'O‘g‘il bola']].map(([v, l]) => ({ v, view: h('b', {}, t(l)) })), () => gender, (v) => {
      gender = v;
      ok.disabled = false;
    }),
    h('p.fine', {}, t('Bir marta tanlanadi, keyin faqat administrator o‘zgartiradi.')),
    ok,
    h('button.btn.quiet', { onclick: leave }, t('Orqaga')),
  ], true);
}

function askLeave() {
  haptic();
  sheet([
    h('h2', {}, t('Suhbatdan chiqasizmi?')), h('p', {}, t('Sheriklaringiz siz bilan xayrlashishga ulgursin.')),
    h('button.btn', { onclick: () => (closeSheet(), (S.busy = 'next'), sock.emit('leave')) }, t('Boshqa sherik topish')),
    h('button.btn.bad', { onclick: () => (closeSheet(), sock.emit('leave')) }, t('Chiqish')),
    h('button.btn.quiet', { onclick: closeSheet }, t('Qolish')),
  ]);
}

function report(one) {
  const people = one ? [one] : (S.room?.members || []).filter((m) => m.id !== S.me);
  if (!people.length) return;
  let who = people.length === 1 ? people[0].id : null;
  let reason = null;
  const note = h('textarea', { rows: 2, maxLength: 500, placeholder: t('Xohlasangiz, qisqa yozing'), 'aria-label': t('Xohlasangiz, qisqa yozing') });
  const ok = h('button.btn.bad', {
    disabled: true,
    onclick: () => {
      ok.disabled = true;
      sock.timeout(8000).emit('report', { id: who, reason, note: note.value }, (e, r) => {
        if (e || !r?.ok) {
          ok.disabled = false;
          return toast(t('Shikoyatni yuborib bo‘lmadi'), 'warn');
        }
        S.met.delete(who);
        closeSheet();
        toast(t('Shikoyat yuborildi'));
        if (S.screen === 'ended') lobby();
      });
    },
  }, t('Yuborish'));
  const ready = () => (ok.disabled = !(who && reason));
  sheet([
    h('h2', {}, people.length === 1 ? `${t('Shikoyat qilish')}: ${people[0].name}` : t('Shikoyat qilish')),
    people.length > 1 && choice(t('Kim haqida?'), people.map((p) => ({ v: p.id, view: h('b', {}, p.name) })), () => who, (v) => ((who = v), ready())),
    h('div.list', {}, choice(t('Nima bo‘ldi?'), [['rude', 'Haqorat yoki qo‘pol gap'], ['indecent', 'Nojo‘ya xatti-harakat'], ['fake', 'O‘zini boshqa odam qilib ko‘rsatdi'], ['other', 'Boshqa sabab']].map(([v, l]) => ({ v, view: h('b', {}, t(l)) })), () => reason, (v) => ((reason = v), ready()))),
    note,
    h('p.fine', {}, t('Shikoyatni markaz administratori ko‘radi. Siz u bilan boshqa tushmaysiz.')),
    ok,
    h('button.btn.quiet', { onclick: closeSheet }, t('Yopish')),
  ]);
}

/* ------------------------------------------------------------------- start */

const leave = () => send({ t: 'back' });
function goBack() {
  if (S.screen === 'room') return askLeave();
  if (S.screen === 'search') return S.room?.status === 'waiting' && sock.emit('leave');
  if (S.screen === 'ended') return lobby();
  leave();
}

async function boot() {
  show('wait', h('main.wait', {}, h('i.spin')));
  const me = await check();
  if (!me) return;
  connect();
  if (!me.gender) setTimeout(() => S.screen !== 'shut' && welcome(), 350);
}

onHost((m) => {
  if (m.t === 'init') {
    S.platform = m.platform;
    setLang(m.lang);
    document.body.dataset.offline = t('Aloqa yo‘q, qayta ulanmoqda…');
    document.body.classList.toggle('nested', !!m.noBack);
    const st = document.documentElement.style;
    if (m.top) st.setProperty('--top', `${m.top}px`);
    if (m.bottom) st.setProperty('--bottom', `${m.bottom}px`);
    if (!S.screen) boot();
  } else if (m.t === 'back' && !closeSheet()) goBack();
});

let wakeLock = null;
const stayAwake = async () => {
  const want = !!S.room && document.visibilityState === 'visible';
  if (want && !wakeLock) wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
  else if (!want && wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
  wakeLock?.addEventListener('release', () => (wakeLock = null), { once: true });
};
setInterval(stayAwake, 3000);
window.addEventListener('pagehide', () => {
  sock?.disconnect();
  media.close();
});
window.addEventListener('pageshow', (e) => e.persisted && location.reload());
send({ t: 'ready' });
