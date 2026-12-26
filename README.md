# ChainlyFinance

Backend **ChainlyFinance** — folder terpisah `chainlyfinance/`, repo `chainlyfinance-platform`.

- **ChainlyLoans** — kredit motor, elektronik, dan pinjaman tunai, terhubung ke **ChainlyBank**
  (pencairan & debit cicilan dari saldo bank).
- **ChainlyPayLater** — belanja di **ChainlyMarketplace**, bayar nanti / dicicil.
- Satu akun **ChainlySSO** dengan ekosistem Chainly lainnya.

**Demo live:** https://zmsg.my.id/chainlyfinance/

> ⚠️ **Demo fiktif untuk portofolio.** Bukan lembaga keuangan berizin (bukan bank,
> multifinance, atau penyelenggara BNPL terdaftar OJK), bukan penawaran kredit nyata.
> Semua angka, skor, dan saldo adalah data contoh.

## Jalankan lokal

Butuh Node.js ≥ 22 (memakai `node:sqlite` bawaan). **Tanpa dependensi eksternal** —
server memakai `node:http` (pola yang sama dengan repo Chainly saudara seperti
`chainlymarketplace`), jadi tidak perlu `npm install` / jaringan.

```bash
npm test    # node --test tests/*.test.js
npm start   # http://localhost:4184  (PORT=xxxx untuk ganti)
```

Database default in-memory. Untuk persisten:
`CHAINLYFINANCE_DB=./chainlyfinance.db npm start`.

Login demo: `chainly@chainly.id` / `chainly-demo` — profil baru mulai **bersih**:
tanpa saldo, pinjaman, tagihan, atau limit contoh. **Ajukan profil dulu**
(`POST /api/profile/apply`); setelah disetujui limit baru muncul:
ChainlyLoans maks 5× penghasilan (maks Rp50 jt), PayLater maks 1× penghasilan
(maks Rp10 jt), dibulatkan ke bawah per Rp500 rb. Penghasilan < Rp2 jt/bulan
ditolak. Loans/PayLater terblokir (403) sebelum profil disetujui.

## Produk & bunga

| Produk | Bunga | Plafon / limit |
|---|---|---|
| Kredit motor | 1,49%/bulan | pinjaman maks. Rp50.000.000 |
| Kredit elektronik | 1,99%/bulan | pinjaman maks. Rp50.000.000 |
| Pinjaman tunai | 2,49%/bulan | pinjaman maks. Rp50.000.000 |
| ChainlyPayLater 1 bulan | 0% | limit dari profil (maks Rp10.000.000) |
| ChainlyPayLater 3/6/12 bulan | 1,5%/bulan | limit dari profil (maks Rp10.000.000) |

Cicilan anuitas: `bulanan = P·r / (1 − (1+r)^−n)`. Persetujuan pinjaman memakai
**DTI ≤ 40%** — (total cicilan aktif + cicilan baru) / penghasilan.
Pelunasan dipercepat: sisa pokok + penalti 1%, bunga mendatang dihapuskan.

## API (JSON)

Semua endpoint selain health/catalog/login/simulate butuh header
`Authorization: Bearer <token>` dari login.

| Method | Endpoint | Keterangan |
|---|---|---|
| GET | `/api/health` | status layanan |
| POST | `/api/auth/login` | `{email,password}` → `{token,user}` (demo ChainlySSO) |
| GET | `/api/me` | user + status profil finance |
| GET | `/api/profile` | status pengajuan profil & limit (0 sebelum disetujui) |
| POST | `/api/profile/apply` | `{name,job,income,city}` → 201 disetujui + limit / 422 ditolak |
| GET | `/api/catalog` | katalog motor/elektronik/tunai/paylater + bunga & limit |
| POST | `/api/loans/simulate` | `{kind,price,dp,tenor}` → pokok, cicilan, total, jadwal |
| POST | `/api/loans/apply` | `{kind,item,price,dp,tenor,income,job}` → 201 disetujui (+pencairan) / 422 ditolak (alasan DTI dll.) |
| GET | `/api/loans` | daftar pinjaman + sisa tagihan |
| GET | `/api/loans/:id` | detail + jadwal cicilan + pencairan |
| POST | `/api/loans/:id/pay` | bayar cicilan berikutnya; debit saldo ChainlyBank atomik; saldo kurang → 402 |
| POST | `/api/loans/:id/settle` | pelunasan dipercepat; `{quoteOnly:true}` untuk kutipan saja |
| GET | `/api/paylater/limit` | `{limit,used,available}` |
| POST | `/api/paylater/checkout` | `{items:[{name,price,qty}],tenor}` → pesanan; melebihi limit → 402 |
| GET | `/api/paylater/orders` | daftar pesanan PayLater + jadwal |
| POST | `/api/paylater/orders/:id/pay` | bayar cicilan PayLater berikutnya (debit ChainlyBank) |
| GET | `/api/bills` | semua tagihan mendatang (pinjaman + PayLater) terurut tanggal |
| GET | `/api/notifications` | notifikasi pengguna |
| GET | `/api/credit-score` | skor kredit demo (bukan SLIK OJK) |

Contoh:

```bash
TOKEN=$(curl -s localhost:4184/api/auth/login -H 'content-type: application/json' \
  -d '{"email":"chainly@chainly.id","password":"chainly-demo"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s localhost:4184/api/loans/simulate -H 'content-type: application/json' \
  -d '{"kind":"motor","price":18500000,"dp":3500000,"tenor":24}'
curl -s localhost:4184/api/bills -H "authorization: Bearer $TOKEN"
```

## Arsitektur & integrasi ekosistem

```
server.js        HTTP server (node:http), tabel rute gaya Express
src/finance.js   logika murni: anuitas, simulasi, scoring DTI, PayLater, pelunasan
src/db.js        node:sqlite: users, loans, installments, disbursements,
                 paylater_orders/installments, finance_profiles, notifications (tanpa seed pinjaman/limit)
public/          landing page sederhana → demo live
tests/           node --test (matematika, API end-to-end, atomisitas pembayaran)
```

- **ChainlyBank** — tiap pinjaman disetujui membuat catatan pencairan (`disbursements`)
  ke ref rekening bank pengguna; pinjaman tunai menambah saldo bank; pembayaran cicilan
  dan pelunasan mendebit saldo bank dalam satu transaksi SQLite (gagal = tidak ada
  perubahan, saldo kurang → 402).
- **ChainlyMarketplace** — checkout PayLater menerima `items` keranjang marketplace dan
  mengurangi limit tersedia; pesanan aktif muncul di tagihan gabungan.
- **ChainlySSO** — akun demo yang sama (`chainly@chainly.id`) dengan layanan Chainly lain;
  di demo live, login disinkronkan same-origin seperti layanan Chainly lainnya.

## Lisensi

MIT © 2026 Zico Marchellino Sinaga — lihat [LICENSE](LICENSE).
