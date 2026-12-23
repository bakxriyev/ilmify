/* The student site (iframe) or the phone app (WebView) around this page. It owns the sign-in, the
   location permission and every request; this page only draws and asks. */
const waiting = new Map();
const listeners = [];
let n = 0;
const native = window.ReactNativeWebView;
const framed = window.parent !== window;
export const standalone = !native && !framed;

let fake = null;
export const useFake = (fn) => (fake = fn);

export function send(msg) {
  if (native) native.postMessage(JSON.stringify(msg));
  else if (framed) window.parent.postMessage({ ilmifyMap: msg }, '*');
  else fake?.(msg, receive);
}

function receive(msg) {
  if (msg.t === 'res') {
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (!w) return;
    clearTimeout(w.timer);
    if (msg.ok) w.ok(msg.data);
    else w.no(Object.assign(new Error(msg.error || 'xato'), { status: msg.status || 0 }));
    return;
  }
  listeners.forEach((f) => f(msg));
}
window.__ilmifyMap = receive;
window.addEventListener('message', (e) => {
  if (framed && e.source === window.parent && e.data?.ilmifyMap) receive(e.data.ilmifyMap);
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
