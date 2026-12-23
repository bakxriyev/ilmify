/* The student site (iframe) or the phone app (WebView) around this page. It owns the sign-in and
   signs every request; this page never sees the session, only a short ticket for its socket. */
const waiting = new Map();
const listeners = [];
let n = 0;
const native = window.ReactNativeWebView;
const framed = window.parent !== window;
export const standalone = !native && !framed;

export function send(msg) {
  if (native) native.postMessage(JSON.stringify(msg));
  else if (framed) window.parent.postMessage({ ilmifySpeaking: msg }, '*');
  else if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) alone(msg);
}

function receive(msg) {
  if (msg.t === 'res') {
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (!w) return;
    clearTimeout(w.timer);
    if (msg.ok) w.ok(msg.data);
    else w.no(Object.assign(new Error('xato'), { status: msg.status || 0 }));
    return;
  }
  listeners.forEach((f) => f(msg));
}
window.__ilmifySpeaking = receive;
window.addEventListener('message', (e) => {
  if (framed && e.source === window.parent && e.data?.ilmifySpeaking) receive(e.data.ilmifySpeaking);
});

export const onHost = (f) => listeners.push(f);

/** A request made by the host with the student's own session. */
export const call = (method, path, body) =>
  new Promise((ok, no) => {
    const id = ++n;
    const timer = setTimeout(() => {
      waiting.delete(id);
      no(Object.assign(new Error('timeout'), { status: 0 }));
    }, 15000);
    waiting.set(id, { ok, no, timer });
    send({ t: 'call', id, method, path, body });
  });

/** Opened by itself on a developer's machine: a test session is put in `sessionStorage.token`. */
async function alone(m) {
  const q = new URLSearchParams(location.search);
  if (m.t === 'ready') setTimeout(() => receive({ t: 'init', platform: 'web', lang: q.has('en') ? 'en' : 'uz', top: 0, bottom: 0 }));
  if (m.t !== 'call') return;
  const r = await fetch(m.path, {
    method: m.method, body: m.body && JSON.stringify(m.body),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.token || ''}` },
  }).catch(() => null);
  receive({ t: 'res', id: m.id, ok: !!r?.ok, status: r?.status, data: r?.ok ? await r.json() : undefined });
}
