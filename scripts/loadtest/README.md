# Yuk testi (100 ta markaz)

Faqat **alohida test bazasida** ishlating, hech qachon asosiy bazada emas.

1. Test bazasi (asosiy bazaning nusxasi + 100 ta soxta markaz: 60 ming o'quvchi, 5 mln davomat):
   ```bash
   createdb ilmify_load
   pg_dump -Fc ilmify | pg_restore -d ilmify_load --no-owner
   psql -d ilmify_load -f scripts/loadtest/seed.sql
   psql -d ilmify_load -f migrations/2026-12-12-performance-indexes.sql
   psql -d ilmify_load -c "delete from telegram_bots; update telegram_settings set bot_token='', is_active=false"
   ```
2. Test backend (alohida port, SMS/AI o'chirilgan):
   ```bash
   NODE_ENV=production APP_PORT=4001 DB_NAME=ilmify_load JWT_SECRET=<32+ belgili tasodifiy> \
   ESKIZ_BASE_URL=http://127.0.0.1:9 ANTHROPIC_API_KEY= node dist/src/main.js
   ```
3. Test (`PEAK` = bir vaqtdagi virtual foydalanuvchilar, `BASES` = bir nechta nusxa):
   ```bash
   PEAK=300 HOLD=2m k6 run scripts/loadtest/test.js
   ```
4. Tugagach: `dropdb ilmify_load`.

Natija (2026-12-12, MacBook, 4 nusxa): 300 virtual foydalanuvchi, 413 so'rov/s, o'rtacha 38 ms, p95 146 ms, 0 xato.
