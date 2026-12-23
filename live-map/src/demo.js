/* Opened on its own on a developer's machine, the page plays a made-up group. Anywhere else a
   bare visit shows nothing: the map belongs inside the site or the app. */
import { useFake } from './host.js';

export default function demo() {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return;
  const C = { lat: 41.2856, lng: 69.2041 };
  const names = ['Zilola Tursunova', 'Feruza Aliyeva', 'Firdavs Tursunov', 'Jamshid Ismoilov', 'Mubina Umarova', 'Sanjar Karimov', 'Ulug‘bek Nazarov'];
  const kinds = ['penguin', 'snowman', 'bear', 'fox', 'bunny', 'cat'];
  const me = { id: 1, first_name: 'Zilola', last_name: 'Tursunova', photo: null, avatar: 'penguin', sharing: !location.search.includes('ask'), asked: !location.search.includes('ask') };
  const hard = location.search.includes('hard');
  if (hard) {
    names[0] = 'Abdurahmonqul Xudoyberdiyev-Muhammadaliyev';
    names[1] = 'Muhammadsolihxo‘ja Abdulhamidxo‘jayev';
    names[2] = 'O Q';
    me.first_name = 'Abdurahmonqul';
  }
  const t0 = Date.now();
  const at = (dx, dy) => ({ lat: C.lat + dy / 111320, lng: C.lng + dx / 83600 });
  const people = () => {
    const s = (Date.now() - t0) / 1000;
    const go = (x0, y0, dx, dy, k) => ({ ...at(x0 + dx * s, y0 + dy * s), kmh: k, heading: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360 });
    const far = Math.max(0, 260 - s * 11);
    return [
      { ...at(-140, 60), kmh: 0 }, go(-220, -170, 1.2, 0.3, 4.6), { ...at(-far, -far * 0.4), kmh: far > 60 ? 42 : 0, heading: 65 },
      go(210, 190, -0.4, -3.4, 13), { ...at(20, 10), kmh: 0 }, { ...at(32, -10), kmh: 0 }, { ...at(190, -120), kmh: 0, age: 1500, online: false },
    ].map((p, i) => ({ id: i + 1, first_name: names[i].split(' ')[0], last_name: names[i].split(' ')[1], photo: hard && i < 3 ? 'none.webp' : null, avatar: i ? kinds[i % 6] : me.avatar, accuracy: 9, heading: null, online: true, age: 2, ...p }));
  };
  useFake((m, reply) => {
    const later = (x) => setTimeout(() => reply(x), 60);
    if (m.t === 'ready') later({ t: 'init', lang: location.search.includes('en') ? 'en' : 'uz', base: location.origin, geo: 'on' });
    if (m.t === 'share') { me.sharing = m.on; me.asked = true; later({ t: 'share', sharing: m.on, geo: m.on ? 'on' : 'off' }); }
    if (m.t !== 'call') return;
    let data = {};
    if (m.path === '/live-map') data = { me, avatars: kinds, center: { name: hard ? 'Muhammad al-Xorazmiy nomidagi xalqaro til va matematika markazi' : 'Bahriyev Learning Center', logo: null, ...(location.search.includes('nocenter') ? { lat: null, lng: null } : C), radius: 100 }, groups: [{ id: 90, name: hard ? 'IELTS Intensive kechki 18:00 (Chilonzor filiali)' : 'IELTS 1', branch: 'Chilonzor filiali' }, ...(hard ? [{ id: 91, name: 'Matematika 7-sinf', branch: null }, { id: 92, name: 'Ingliz tili', branch: null }] : [])] };
    else if (m.path.includes('/group/')) data = { total: 14, people: people().filter((p) => p.id !== 1 || me.sharing) };
    else Object.assign(me, m.body);
    later({ t: 'res', id: m.id, ok: true, data });
  });
}
