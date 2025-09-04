# Keuangan App (Personal/Keluarga) — Starter (Fixed for SQLite)
Backend minimal dengan Express + Prisma + SQLite.
**Catatan:** Prisma untuk SQLite tidak mendukung enum native, jadi field tipe disimpan sebagai `String` (mis. "cash", "expense", dll).

## Prasyarat
- Node.js LTS (18.x/20.x disarankan)
- VS Code

## Cara jalanin
```bash
npm i
cp .env.example .env
npx prisma generate
npx prisma migrate dev --name init
npm run seed
npm run dev
# buka http://localhost:3001/
```

## Endpoint ringkas
- GET /wallets
- POST /wallets { name, type, opening }
- GET /categories
- POST /categories { name, kind }
- GET /transactions?from=&to=&type=&walletId=
- POST /transactions { walletId, categoryId, type, amount, txDate, notes }
  - Transfer: { type:"transfer", walletId, relatedWalletId, amount, txDate }
- GET /budgets?year=2025&month=9
- POST /budgets { categoryId, year, month, limit }
- GET /reports/summary?from=&to=
- GET /reports/by-category?from=&to=
