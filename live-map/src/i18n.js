const EN = {
  'Jonli xarita': 'Live map', 'Orqaga': 'Back', 'Avatarim': 'My character', 'Hammani ko‘rsatish': 'Show everyone', 'Mening joyim': 'My place', 'O‘quv markaz': 'Learning center',
  '{n} kishi xaritada': '{n} on the map', 'Xaritada hech kim yo‘q': 'Nobody on the map', 'Siz': 'You', 'Markazda': 'At the center', 'hozir shu yerda': 'here now', '{n} km/soat': '{n} km/h',
  'hozirgina': 'just now', '{n} daqiqa oldin': '{n} min ago', '{n} soat oldin': '{n} h ago', 'Markazgacha {d}': '{d} to the center', '{n} m': '{n} m', '{n} km': '{n} km',
  'Meni xaritada ko‘rsatish': 'Show me on the map', 'Yoqilgan. Faqat guruhdoshlaringiz ko‘radi': 'On. Only your group sees you', 'O‘chiq. Siz ko‘rinmaysiz, boshqalarni ko‘rasiz': 'Off. You are hidden, you still see others',
  'Joylashuvingiz aniqlanmoqda…': 'Finding your place…', 'Bu qurilma joylashuvni yubormayapti': 'This device is not sending its place', 'Yoqish': 'Turn on', 'Joylashuvga ruxsat berilmagan': 'Location is not allowed',
  'Sozlamalarni ochish': 'Open settings', 'Brauzer manzil satridagi qulf belgisini bosib, joylashuvga ruxsat bering.': 'Tap the lock in the browser’s address bar and allow location.', 'Bu qurilmada joylashuvni aniqlab bo‘lmadi': 'This device could not find its place',
  'Guruhdoshlaringiz qorli xaritada': 'Your group on a snowy map', 'Kim yo‘lda, kim yetib kelgan, hammasi jonli ko‘rinadi. Siz ham qo‘shilasizmi?': 'See live who is on the way and who has arrived. Want to join in?',
  'Sizni faqat guruhdoshlaringiz ko‘radi': 'Only your group can see you', 'Joylashuv faqat ilova yoki sayt ochiq paytda yuboriladi': 'Your place is sent only while the app or site is open', 'Istalgan payt o‘chirasiz, joyingiz darhol o‘chadi': 'Turn it off any time and your place is erased at once',
  'Avataringizni tanlang': 'Choose your character', 'Ha, meni ko‘rsat': 'Yes, show me', 'Hozircha faqat ko‘raman': 'Just looking for now', 'Tayyor': 'Done',
  'Hali hech kim yoqmagan. Birinchi bo‘ling!': 'Nobody has joined yet. Be the first!', 'Markaz hali xaritaga qo‘yilmagan': 'The center is not on the map yet',
  'Siz hali guruhga qo‘shilmagansiz': 'You are not in a group yet', 'Guruhga qo‘shilganingizdan keyin guruhdoshlaringiz shu yerda ko‘rinadi.': 'Your classmates will appear here once you join a group.',
  'Yetib keldingiz! Markaz sizni kutyapti': 'You made it! The center is glad to see you', '{name} markazga yetib keldi': '{name} has arrived', 'Aloqa yo‘q, qayta ulanmoqda…': 'No connection, trying again…',
  'Xarita ochilmadi': 'The map did not open', 'Internetni tekshirib, qayta urinib ko‘ring.': 'Check the internet and try again.', 'Qayta urinish': 'Try again', 'Bu telefon 3D xaritani ko‘rsata olmaydi': 'This phone cannot draw the 3D map', 'Yopish': 'Close', 'Kuzatish': 'Follow', 'Kuzatilmoqda': 'Following', 'Saqlanmadi. Qayta urinib ko‘ring': 'Not saved. Try again',
  Pingvin: 'Penguin', 'Qor odam': 'Snowman', Ayiqcha: 'Bear', Tulki: 'Fox', Quyon: 'Bunny', Mushuk: 'Cat',
};
let en = false;
export const setLang = (l) => (en = l === 'en');
export const decimal = (n) => (en ? String(n) : String(n).replace('.', ','));
export function t(s, vars) {
  let out = en ? EN[s] ?? s : s;
  for (const k in vars) out = out.replace(`{${k}}`, vars[k]);
  return out;
}
