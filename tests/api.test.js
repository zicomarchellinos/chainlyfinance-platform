"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { server } = require("../server");

let base, token;
test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function call(method, path, body, auth = true) {
  const res = await fetch(base + path, { method,
    headers: { "content-type": "application/json",
      ...(auth && token ? { authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}

test("login demo + profil baru bersih: tanpa saldo/limit/pinjaman contoh", async () => {
  const bad = await call("POST", "/api/auth/login",
    { email: "chainly@chainly.id", password: "salah" }, false);
  assert.equal(bad.status, 401);
  const ok = await call("POST", "/api/auth/login",
    { email: "chainly@chainly.id", password: "chainly-demo" }, false);
  assert.equal(ok.status, 200);
  token = ok.data.token; assert.ok(token);
  const me = await call("GET", "/api/me");
  assert.equal(me.data.user.bankBalance, 0);
  assert.equal(me.data.profile.status, "none");
  assert.deepEqual(me.data.profile.limits, { loans: 0, paylater: 0 });
  assert.match(me.data.user.bankAccountRef, /^CB-/);
  const noAuth = await fetch(base + "/api/me");
  assert.equal(noAuth.status, 401);
});

test("catalog + simulate; loans/paylater terblokir sebelum profil disetujui, lalu ajukan profil", async () => {
  const cat = await call("GET", "/api/catalog", null, false);
  assert.ok(cat.data.catalog.some((c) => c.kind === "motor"));
  assert.ok(cat.data.catalog.some((c) => c.kind === "paylater"));
  const sim = await call("POST", "/api/loans/simulate",
    { kind: "motor", price: 18_500_000, dp: 3_500_000, tenor: 24 }, false);
  assert.equal(sim.data.monthly, 747_992);
  assert.equal((await call("GET", "/api/loans")).data.loans.length, 0);
  assert.equal((await call("GET", "/api/paylater/orders")).data.orders.length, 0);
  assert.equal((await call("GET", "/api/bills")).data.bills.length, 0);
  const blockedLoan = await call("POST", "/api/loans/apply",
    { kind: "tunai", item: "Tunai", price: 2_000_000, dp: 0, tenor: 6, income: 9_000_000, job: "Karyawan" });
  assert.equal(blockedLoan.status, 403);
  const blockedPl = await call("POST", "/api/paylater/checkout",
    { items: [{ name: "Sepatu", price: 600_000 }], tenor: 1 });
  assert.equal(blockedPl.status, 403);
  const low = await call("POST", "/api/profile/apply",
    { name: "Budi Demo", job: "Freelancer", income: 1_500_000, city: "Bekasi" });
  assert.equal(low.status, 422);
  assert.equal(low.data.profile.status, "rejected");
  assert.deepEqual(low.data.limits, { loans: 0, paylater: 0 });
  const prof = await call("POST", "/api/profile/apply",
    { name: "Budi Demo", job: "Karyawan swasta", income: 7_000_000, city: "Bekasi" });
  assert.equal(prof.status, 201);
  assert.equal(prof.data.profile.status, "approved");
  assert.deepEqual(prof.data.limits, { loans: 35_000_000, paylater: 7_000_000 });
  const cs = await call("GET", "/api/credit-score");
  assert.ok(cs.data.score >= 300 && cs.data.score <= 850);
});

test("apply: reject by DTI, approve creates loan + disbursement", async () => {
  const reject = await call("POST", "/api/loans/apply",
    { kind: "tunai", item: "Tunai", price: 10_000_000, dp: 0, tenor: 12,
      income: 2_000_000, job: "Freelancer" });
  assert.equal(reject.status, 422);
  assert.equal(reject.data.approved, false);
  const approve = await call("POST", "/api/loans/apply",
    { kind: "elektronik", item: "Laptop 14 inci 16GB RAM", price: 9_499_000,
      dp: 4_499_000, tenor: 12, income: 20_000_000, job: "Karyawan swasta" });
  assert.equal(approve.status, 201);
  assert.equal(approve.data.approved, true);
  assert.equal(approve.data.disbursement.channel, "ChainlyBank");
  assert.equal(approve.data.disbursement.amount, 5_000_000);
  const detail = await call("GET", "/api/loans/" + approve.data.loan.id);
  assert.equal(detail.data.loan.schedule.length, 12);
});

test("pay installment: atomic debit; insufficient balance -> 402, no change", async () => {
  const created = await call("POST", "/api/loans/apply",
    { kind: "motor", item: "Motor Matic 110cc", price: 18_500_000, dp: 3_500_000, tenor: 24,
      income: 20_000_000, job: "Karyawan swasta" });
  assert.equal(created.status, 201);
  const motor = created.data.loan;
  // top up bank balance for payments (no seeded balance anymore)
  const { store } = require("../server");
  store.db.prepare("UPDATE users SET bank_balance=5000000").run();
  const before = (await call("GET", "/api/me")).data.user.bankBalance;
  const pay = await call("POST", `/api/loans/${motor.id}/pay`, {});
  assert.equal(pay.status, 200);
  assert.equal(pay.data.bankBalance, before - pay.data.paid.amount);
  // drain via a big approved cash-out is complex; instead force insufficiency
  // by settling a loan whose quote exceeds the remaining balance
  const laptop = (await call("GET", "/api/loans")).data.loans.find((l) => l.kind === "elektronik");
  const quote = await call("POST", `/api/loans/${laptop.id}/settle`, { quoteOnly: true });
  assert.ok(quote.data.quote.total > 0);
  assert.equal(quote.data.paid, false);
  const balNow = (await call("GET", "/api/me")).data.user.bankBalance;
  assert.ok(quote.data.quote.total > balNow, "quote must exceed balance for this case");
  const failPay = await call("POST", `/api/loans/${laptop.id}/settle`, {});
  assert.equal(failPay.status, 402);
  assert.equal((await call("GET", "/api/me")).data.user.bankBalance, balNow);
  const still = await call("GET", "/api/loans/" + laptop.id);
  assert.equal(still.data.loan.status, "active");
  assert.ok(still.data.loan.schedule.every((r) => r.status === "unpaid"));
});

test("paylater: limit enforced, 1-month 0% checkout, pay installment", async () => {
  const limit = await call("GET", "/api/paylater/limit");
  assert.equal(limit.data.limit, 7_000_000);
  assert.equal(limit.data.available, limit.data.limit - limit.data.used);
  const over = await call("POST", "/api/paylater/checkout",
    { items: [{ name: "TV", price: 20_000_000 }], tenor: 6 });
  assert.equal(over.status, 402);
  const ok = await call("POST", "/api/paylater/checkout",
    { items: [{ name: "Sepatu", price: 600_000, qty: 1 }], tenor: 1 });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.order.rateMonthly, 0);
  assert.equal(ok.data.order.monthly, 600_000);
  const before = (await call("GET", "/api/me")).data.user.bankBalance;
  const pay = await call("POST", `/api/paylater/orders/${ok.data.order.id}/pay`, {});
  assert.equal(pay.status, 200);
  assert.equal(pay.data.status, "lunas");
  assert.equal(pay.data.bankBalance, before - 600_000);
});

test("settle early: quote then pay marks loan lunas", async () => {
  // small cash loan (disburses into bank balance, so settlement is affordable)
  const approve = await call("POST", "/api/loans/apply",
    { kind: "tunai", item: "Pinjaman Tunai", price: 2_000_000, dp: 0, tenor: 6,
      income: 30_000_000, job: "Karyawan swasta" });
  assert.equal(approve.status, 201);
  const loanId = approve.data.loan.id;
  const q = await call("POST", `/api/loans/${loanId}/settle`, { quoteOnly: true });
  assert.equal(q.data.quote.remainingPrincipal, 2_000_000);
  assert.equal(q.data.quote.penalty, 20_000);
  const before = (await call("GET", "/api/me")).data.user.bankBalance;
  const settled = await call("POST", `/api/loans/${loanId}/settle`, {});
  assert.equal(settled.status, 200);
  assert.equal(settled.data.paid, true);
  assert.equal(settled.data.loan.status, "lunas");
  assert.equal(settled.data.bankBalance, before - q.data.quote.total);
  const again = await call("POST", `/api/loans/${loanId}/pay`, {});
  assert.equal(again.status, 409);
  const notif = await call("GET", "/api/notifications");
  assert.ok(notif.data.notifications.length >= 2);
});
