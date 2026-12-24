/* The partners' voices. Each one plays from an element of its own that holds nothing but sound: an
   element that also has a picture stays silent in Chrome until the first video frame, and a partner
   with the camera off never sends one. */
const live = new Map();
const spare = [];
let sink = '';
let blocked = false;
let onBlocked = () => {};
export const whenBlocked = (f) => (onBlocked = f);

function make() {
  const el = document.createElement('audio');
  el.autoplay = true;
  el.setAttribute('playsinline', '');
  document.querySelector('#voices').append(el);
  return el;
}
async function start(el) {
  try {
    await el.play();
    return true;
  } catch (e) {
    // AbortError only means that a newer play() took over.
    if (e.name === 'NotAllowedError' && !blocked) onBlocked((blocked = true));
    return e.name !== 'NotAllowedError';
  }
}
/** Called inside a tap: these elements may play later without another one. */
export function bless(ctx) {
  while (spare.length + live.size < 4) {
    const el = make();
    el.srcObject = ctx.createMediaStreamDestination().stream;
    el.play().catch(() => {});
    spare.push(el);
  }
}
export function voice(id, stream) {
  let el = live.get(id);
  if (!el) live.set(id, (el = spare.pop() || make()));
  if (sink && el.sinkId !== sink) el.setSinkId?.(sink).catch(() => {});
  if (el.srcObject !== stream) el.srcObject = stream;
  start(el);
}
export function hush(id) {
  for (const [k, el] of live) if (id === undefined || k === id) {
    el.srcObject = null;
    live.delete(k);
    spare.push(el);
  }
  if (!live.size) blocked = false;
}
/** Anything that stopped (a phone call, a changed headset) starts again. */
export async function revive() {
  const all = await Promise.all([...live.values()].map((el) => (el.paused || blocked ? start(el) : true)));
  if (blocked && all.every(Boolean)) onBlocked((blocked = false));
}
export const playing = (id) => {
  const el = live.get(id);
  return !!el && !el.paused && el.readyState > 1;
};
export const isBlocked = () => blocked;
export const canPick = () => 'setSinkId' in HTMLMediaElement.prototype;
export async function speaker(id) {
  sink = id;
  await Promise.all([...live.values(), ...spare].map((el) => el.setSinkId?.(id).catch(() => {})));
}
export async function sample(url) {
  const el = new Audio(url);
  if (sink) await el.setSinkId?.(sink).catch(() => {});
  return el.play().catch(() => {});
}
