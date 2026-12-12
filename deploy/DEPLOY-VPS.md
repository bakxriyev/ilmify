# Ilmify'ni VPS'ga qo'yish (2 GB / 2 yadro, Ubuntu 24.04)

Bu yo'riqnoma bitta o'quv markaz bilan 3–4 kunlik test uchun. Hamma narsa bitta serverda turadi:

```
ilmify-edu.uz          -> o'quvchilar va ota-onalar sayti (Next, 3300)
teacher.ilmify-edu.uz  -> ustozlar (o'sha sayt, kirishda "Ustoz" tanlangan holda ochiladi)
admin.ilmify-edu.uz    -> admin panel (Next, 3100)
api.ilmify-edu.uz      -> backend (NestJS, 4000) — saytlar, mobil ilova va bot shu manzilga murojaat qiladi
Nginx + SSL (faqat 80/443 ochiq) · Postgres 17 · Redis · Telegram bot · PM2
```

Domeningiz boshqa bo'lsa, `ilmify-edu.uz` ni hamma joyda o'zingiznikiga almashtiring.
`SERVER_IP` o'rniga VPS'ning IP manzilini yozing.

> **Qaysi buyruq qayerda?** Har bir blok tepasida yozilgan: **[Mac]** — o'z kompyuteringiz terminalida,
> **[Server]** — `ssh` bilan serverga kirgandan keyin.

---

## 0. Tayyorgarlik

1. VPS buyurtmasida operatsion tizim: **Ubuntu 24.04**. Provayder sizga IP va `root` parolini beradi.
2. Domen panelida (DNS) 5 ta **A yozuv** qo'shing, hammasi `SERVER_IP` ga:
   `@`, `www`, `teacher`, `admin`, `api`. DNS tarqalishi 5 daqiqadan 1 soatgacha.
   Tekshirish **[Mac]**: `ping api.ilmify-edu.uz` — server IP'si chiqsa tayyor.

## 1. Serverga kirish va yangilash

**[Mac]**
```bash
ssh root@SERVER_IP
```
**[Server]**
```bash
apt update && apt upgrade -y
timedatectl set-timezone Asia/Tashkent
```

## 2. Swap (qo'shimcha "xotira")

2 GB RAM saytlarni build qilishga yetmaydi. Swap — diskning bir qismini zaxira RAM sifatida ishlatish.
Sekinroq, lekin xotira tugaganda server qotib qolmaydi.

**[Server]**
```bash
fallocate -l 4G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
echo 'vm.swappiness=10' >> /etc/sysctl.conf
sysctl -p
free -h
```
`free -h` da `Swap: 4.0Gi` ko'rinsa — tayyor. `swappiness=10`: swap faqat RAM rostdan tugaganda ishlatiladi.

## 3. Firewall (faqat kerakli eshiklar ochiq)

**[Server]**
```bash
ufw allow OpenSSH
ufw allow 80
ufw allow 443
ufw --force enable
ufw status
```
Postgres (5432) va Redis (6379) tashqaridan yopiq qoladi — shunday bo'lishi kerak.

## 4. Dasturlarni o'rnatish

**[Server]** Node.js 22 va PM2:
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs
npm install -g pm2
node -v
```
**[Server]** Nginx, Redis, SSL uchun certbot:
```bash
apt install -y nginx redis-server certbot python3-certbot-nginx
```
**[Server]** PostgreSQL 17 (kompyuteringizdagi baza 17-versiya, shuning uchun aynan 17):
```bash
apt install -y postgresql-common
/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
apt install -y postgresql-17
```

## 5. Postgres sozlash

**[Server]** `KUCHLI_PAROL` o'rniga o'zingiz o'ylab topgan uzun parol (yozib qo'ying, 8-qadamda kerak):
```bash
sudo -u postgres psql -c "ALTER USER postgres PASSWORD 'KUCHLI_PAROL';"
sudo -u postgres createdb ilmify
```
**[Server]** 2 GB server uchun xotira sozlamalari:
```bash
cat > /etc/postgresql/17/main/conf.d/ilmify.conf <<'EOF'
shared_buffers = 256MB
effective_cache_size = 768MB
work_mem = 4MB
maintenance_work_mem = 64MB
max_connections = 50
EOF
systemctl restart postgresql
```

## 6. Kodni serverga yuklash

**[Server]**
```bash
mkdir -p /var/www/ilmify
```
**[Mac]** (`node_modules`, build fayllari, `.env` va mobil ilova yuklanmaydi):
```bash
cd ~/Desktop/ilmify-edu.uz
rsync -az --progress --exclude node_modules --exclude .next --exclude dist --exclude ilmify_mobile --exclude '.env*' --exclude '*.log' --exclude bot.zip --exclude backend/ai ./ root@SERVER_IP:/var/www/ilmify/
```

## 7. Bazani ko'chirish

**[Mac]** bazadan nusxa olib, serverga yuborish (parolni `backend/.env` dagi `DB_PASSWORD` dan oling):
```bash
/Library/PostgreSQL/17/bin/pg_dump -h localhost -U postgres -Fc ilmify -f ~/Desktop/ilmify.dump
scp ~/Desktop/ilmify.dump root@SERVER_IP:/tmp/
```
**[Server]**
```bash
sudo -u postgres pg_restore -d ilmify --no-owner /tmp/ilmify.dump
sudo -u postgres psql -d ilmify -f /var/www/ilmify/backend/migrations/2026-12-12-performance-indexes.sql
rm /tmp/ilmify.dump
```
> Bu nusxada demo markazlar va `demo1234` parolli test akkauntlar ham bor. Server ochiq internetda —
> testdan oldin ularning parollarini almashtiring yoki demo ma'lumotni o'chiring.

## 8. Backend

**[Server]** maxfiy kalitlarni yaratish (har birini nusxalab oling):
```bash
openssl rand -hex 48
openssl rand -hex 48
openssl rand -hex 24
```
**[Server]** `.env` faylini ochish:
```bash
cd /var/www/ilmify/backend
nano .env
```
Ichiga yozing (`<...>` larni to'ldiring). Kompyuteringizdagi `backend/.env` da boshqa qatorlar ham bor
(`JWT_ACCESS_EXPIRES_IN`, `ESKIZ_FROM`, `SMS_...`, `AI_MODEL` ...) — ularni ham ko'chiring:
```
NODE_ENV=production
APP_PORT=4000
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=ilmify
DB_USER=postgres
DB_PASSWORD=<5-qadamdagi KUCHLI_PAROL>
DB_POOL_MAX=10
JWT_SECRET=<1-kalit>
JWT_ACCESS_SECRET=<1-kalit>
JWT_REFRESH_SECRET=<2-kalit>
SERVICE_API_KEY=<3-kalit>
CORS_ORIGINS=https://ilmify-edu.uz,https://www.ilmify-edu.uz,https://teacher.ilmify-edu.uz,https://admin.ilmify-edu.uz
```
- `DB_SSL` **yozmang** — Postgres shu serverning o'zida.
- **SMS:** `ESKIZ_EMAIL` / `ESKIZ_PASSWORD` yozsangiz, haqiqiy SMS ketadi (har kuni 10:00 va 14:00 da
  to'lov eslatmalari). Test paytida kerak bo'lmasa — bo'sh qoldiring.
- `ANTHROPIC_API_KEY` ni kerak bo'lsa o'zingiz yozasiz (chatga yoki boshqa joyga yubormang).

Saqlash: `Ctrl+O`, `Enter`, chiqish: `Ctrl+X`. Keyin build:
```bash
npm ci
npx nest build
ls dist/src/main.js
```

## 9. Saytlar (Next.js)

`NEXT_PUBLIC_...` manzillari build paytida kodga yoziladi — shuning uchun avval `.env.production`, keyin build.

**[Server]** O'quvchi sayti:
```bash
cd /var/www/ilmify/ilmify_frontend
echo "NEXT_PUBLIC_API_URL=https://api.ilmify-edu.uz" > .env.production
npm ci
NODE_OPTIONS=--max-old-space-size=1536 npm run build
```
**[Server]** Admin panel:
```bash
cd /var/www/ilmify/admin-page
printf "NEXT_PUBLIC_API_URL=https://api.ilmify-edu.uz\nNEXT_PUBLIC_BACKEND_URL=https://api.ilmify-edu.uz\n" > .env.production
npm ci
NODE_OPTIONS=--max-old-space-size=1536 npm run build
```
Har bir build 3–8 daqiqa olishi mumkin (2 yadro + swap). Oxirida `✓ Compiled` va sahifalar ro'yxati chiqsa — tayyor.

## 10. Telegram bot

**[Server]** (`<3-kalit>` — 8-qadamdagi `SERVICE_API_KEY` bilan **bir xil**):
```bash
cd /var/www/ilmify/bot
printf "BACKEND_URL=http://127.0.0.1:4000\nSERVICE_API_KEY=<3-kalit>\n" > .env
npm ci
```

## 11. Hammasini ishga tushirish (PM2)

**[Server]**
```bash
cd /var/www/ilmify
pm2 start deploy/ecosystem.config.js
pm2 save
pm2 startup
pm2 status
```
`pm2 status` da 4 qator (`backend`, `web`, `admin`, `bot`) hammasi **online** bo'lishi kerak.
`pm2 startup` server qayta yoqilganda hammasi o'zi ko'tarilishi uchun.

Tekshirish:
```bash
curl -s localhost:4000/features/me
```
`Avtorizatsiya talab qilinadi` degan javob chiqsa — backend ishlayapti.

## 12. Nginx (domenlarni ilovalarga ulash)

**[Server]**
```bash
cp /var/www/ilmify/deploy/nginx-ilmify.conf /etc/nginx/sites-available/ilmify
ln -s /etc/nginx/sites-available/ilmify /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
```
`nginx -t` — `syntax is ok` deyishi kerak.

## 13. SSL (https)

DNS tayyor bo'lgandan keyin (0-qadam) **[Server]**:
```bash
certbot --nginx -d ilmify-edu.uz -d www.ilmify-edu.uz -d teacher.ilmify-edu.uz -d admin.ilmify-edu.uz -d api.ilmify-edu.uz
```
Email so'raydi va shartlarga rozilik so'raydi — o'zingiz javob berasiz. Sertifikat 90 kunda o'zi yangilanadi.

## 14. Kunlik backup

**[Server]**
```bash
chmod +x /var/www/ilmify/deploy/backup.sh
/var/www/ilmify/deploy/backup.sh
crontab -e
```
Ochilgan faylning oxiriga shu qatorni qo'shing (har kuni 03:30 da):
```
30 3 * * * /var/www/ilmify/deploy/backup.sh >> /var/log/ilmify-backup.log 2>&1
```
Vaqti-vaqti bilan nusxani o'z kompyuteringizga oling **[Mac]**:
```bash
scp -r root@SERVER_IP:/var/backups/ilmify ~/Desktop/ilmify-backup
```

## 15. Tekshirish va kuzatish

- `https://api.ilmify-edu.uz/features/me` — JSON javob.
- `https://ilmify-edu.uz` — o'quvchi/ota-ona kirishi, `https://teacher.ilmify-edu.uz` — "Ustoz" tanlangan kirish,
  `https://admin.ilmify-edu.uz` — admin panel. Hammasida login ishlashi kerak.
- **[Server]** foydali buyruqlar:
  ```bash
  pm2 status
  pm2 logs backend --lines 50
  pm2 monit
  free -h
  df -h
  ```
- [UptimeRobot](https://uptimerobot.com) (bepul): `https://api.ilmify-edu.uz/features/me` ni har 5 daqiqada tekshiradi,
  tushib qolsa Telegram/email'ga xabar beradi.

## 16. Mobil ilova

`ilmify_mobile` da API manzili standart holatda `https://api.ilmify-edu.uz` — o'zgartirish shart emas.
Server ishga tushgach mobil ilova o'zi shu serverga ulanadi.

## 17. Kodni yangilash (keyinchalik)

**[Mac]** — 6-qadamdagi `rsync` buyrug'ini qayta ishga tushiring. Keyin **[Server]**:
```bash
cd /var/www/ilmify/backend && npm ci && npx nest build && pm2 restart backend
cd /var/www/ilmify/ilmify_frontend && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build && pm2 restart web
cd /var/www/ilmify/admin-page && npm ci && NODE_OPTIONS=--max-old-space-size=1536 npm run build && pm2 restart admin
```
Faqat o'zgargan qismni yangilasangiz bo'ladi. Yangi `migrations/*.sql` fayl bo'lsa, uni ham `psql -f` bilan ishga tushiring.

---

## Muammo bo'lsa

| Belgi | Nima qilish |
|---|---|
| `pm2 status` da `errored` | `pm2 logs <nomi> --lines 100` — xato matnini o'qing |
| Build paytida `Killed` | Swap yoqilmagan: `free -h` ni tekshiring (2-qadam) |
| Backend: `JWT_SECRET ... too short` | `.env` dagi `JWT_SECRET` kamida 32 belgi bo'lsin |
| Backend: `does not support SSL` | `.env` da `DB_SSL` bo'lmasin |
| Sayt `502 Bad Gateway` | Ilova to'xtagan: `pm2 status`, `pm2 restart all` |
| `certbot` xato beradi | DNS hali tarqalmagan: `ping api.ilmify-edu.uz` IP'ni ko'rsatishini kuting |
