# Demo markaz: Kelajak Akademiyasi (faqat lokal baza)

`scripts/seed-demo.js` lokal bazada alohida **demo markaz** yaratadi. Bu ekran yozib olish, video tayyorlash va qo'lda test qilish uchun. Mavjud markazlarga tegmaydi. Barcha telefonlar mavjud bo'lmagan `+998 00` kodida, shuning uchun hech kimga SMS yoki xabar ketmaydi.

```bash
npm run seed:demo          # yaratish
npm run seed:demo:reset    # o'chirib, qaytadan yaratish
npm run seed:demo:remove   # butunlay o'chirish
```

## Kirish ma'lumotlari

| Kim | Sahifa | Telefon (login) | Parol |
|---|---|---|---|
| Direktor (hamma bo'lim) | admin panel `/login` | `00 000 00 01` | `Demo2026` |
| Admin (keng ruxsat) | admin panel `/login` | `00 000 00 02` | `demo1234` |
| Kassir-admin (to'lov, student, davomat) | admin panel `/login` | `00 000 00 03` | `demo1234` |
| O'qituvchi | o'qituvchi sayti | `+99800010001` (…`+99800010015` gacha) | `demo1234` |

Student va ota-ona parollari tasodifiy. Ularni admin panelda student yoki ota-ona sahifasida ko'rish mumkin.

## Mobil ilovalar uchun tayyor test hisoblari

`ilmify_mobile` ilovalarini lokal backend bilan sinash uchun. Kirish oynasida `+998` dan keyingi raqamlarni yozasiz.

| Ilova | Kim | `+998` dan keyin yoziladi | Parol |
|---|---|---|---|
| Ilmify O'quvchi | Ibrohim Sharipov (IELTS Intensive 7.0) | `002001678` | `291768` |
| Ilmify Ustoz | Dilshod Karimov (2 ta guruh) | `00010001` | `demo1234` |
| Ilmify Ota-ona | Nozima Sharipova (2 farzand: Ibrohim va Zafar) | `005000009` | `789267` |

- Bu hisoblar faqat **lokal demo bazada** bor, `api.ilmify-edu.uz` da ishlamaydi. Ilovani `EXPO_PUBLIC_API_URL=http://<kompyuter IP>:4000` bilan ishga tushiring.
- O'quvchi va ota-ona parollari tasodifiy: `npm run seed:demo:reset` dan keyin o'zgaradi. Yangisini admin panelda shu odamning sahifasidan oling.
- Ota-onaning ikkinchi farzandi (Zafar) 27-oktabrda guruhdan chiqqan: "guruhda emas" holatini sinash uchun qulay.

## Nima yaratiladi

- **Markaz:** faol, tarifi 2027-06-01 gacha, chek sozlamalari va manzil bilan.
- **Xodimlar:** 3 ta admin, 15 ta o'qituvchi (oylik foizlari bilan), 8 ta xona.
- **Guruhlar va darslar:**
  - 20 ta guruh: IELTS, General English, DTM fanlari, Kids, SAT, Python, koreys, nemis tillari va boshqalar.
  - Darslar 2026-06 dan 2026-12-31 gacha, toq yoki juft kunlarda.
- **Studentlar va davomat:**
  - 2670 ta student. ~12% ikkita guruhda o'qiydi, ~6% guruhdan chiqib ketgan.
  - Har bir o'tgan dars bo'yicha davomat bor. Bugun ba'zi guruhlarda davomat to'liq, ba'zilarida qisman, ba'zilarida umuman belgilanmagan.
  - ~3% studentda ketma-ket qoldirilgan darslar bor, ular "xavf ostida" ro'yxatiga tushadi.
- **To'lovlar:**
  - Har oy bo'yicha to'lovlar: o'z vaqtida to'laydiganlar, kechikib to'laydiganlar (qisman to'lovlar bilan) va qarzdorlar.
  - Naqd, karta, Click va yarim-yarim usullari, bugungi kassa ham to'ldirilgan.
  - 7 ta bekor qilingan to'lov va oxirgi 45 kunlik chop etilgan cheklar bor.
  - Narxlar backend formulasi bilan hisoblanadi: oy o'rtasida qo'shilgan yoki chiqib ketgan student o'tilgan darslarga qarab to'laydi.
- **Ota-onalar:** ~2350 ta. Ba'zilarining 2 ta farzandi bor.
- **CRM:** 230 ta lead, 5 ta manba, 8 ta kurs.
- **Boshqalar:** oylik xarajatlar, o'qituvchilarning joylashuv bo'yicha check-in'lari, direktorga bildirishnomalar.

Sanalar bugungi kunga nisbatan hisoblanadi. Videoni boshqa kuni yozsangiz, `npm run seed:demo:reset` buyrug'i ma'lumotlarni o'sha kunga moslab qayta yaratadi.
