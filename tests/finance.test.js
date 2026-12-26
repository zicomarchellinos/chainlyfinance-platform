"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../src/finance");

test("annuity math exact (motor 1.49%/mo)", () => {
  assert.equal(F.annuity(10_000_000, 0.0149, 12), 916_229);
  assert.equal(F.annuity(15_000_000, 0.0149, 24), 747_992);
  assert.equal(F.annuity(5_000_000, 0.0249, 12), 487_141); // tunai
  assert.equal(F.annuity(1_200_000, 0, 1), 1_200_000);     // paylater 0%
});

test("simulate: schedule sums to totalPay, principal amortises to zero", () => {
  const s = F.simulateLoan({ kind: "elektronik", price: 9_499_000, dp: 1_499_000, tenor: 12 });
  assert.equal(s.principal, 8_000_000);
  assert.equal(s.rateMonthly, 0.0199);
  assert.equal(s.schedule.length, 12);
  assert.equal(s.schedule.reduce((a, r) => a + r.amount, 0), s.totalPay);
  assert.equal(s.schedule.reduce((a, r) => a + r.principal, 0), s.principal);
  assert.equal(s.schedule.at(-1).balanceAfter, 0);
  assert.equal(s.totalInterest, s.totalPay - s.principal);
  assert.ok(s.totalInterest > 0);
});

test("simulate: rejects over-limit principal and bad kind", () => {
  assert.throws(() => F.simulateLoan({ kind: "tunai", price: 60_000_000, dp: 0, tenor: 12 }), /plafon/);
  assert.throws(() => F.simulateLoan({ kind: "rumah", price: 1_000_000, tenor: 12 }), /kind/);
  assert.throws(() => F.simulateLoan({ kind: "motor", price: 10_000_000, dp: 10_000_000, tenor: 12 }), /dp/);
});

test("scoring: DTI 40% boundary approve/reject", () => {
  const ok = F.scoreLoan({ income: 10_000_000, monthly: 3_000_000, existingMonthly: 1_000_000, job: "Karyawan" });
  assert.equal(ok.dti, 0.4); assert.equal(ok.approved, true);
  const no = F.scoreLoan({ income: 10_000_000, monthly: 3_100_000, existingMonthly: 1_000_000, job: "Karyawan" });
  assert.equal(no.approved, false); assert.match(no.reasons.join(" "), /DTI/);
  assert.equal(F.scoreLoan({ income: 0, monthly: 1, job: "" }).approved, false);
});

test("paylater quote: 1 month 0%, longer tenor 1.5%/mo annuity", () => {
  const one = F.quotePaylater({ items: [{ name: "A", price: 750_000, qty: 2 }], tenor: 1 });
  assert.equal(one.total, 1_500_000);
  assert.equal(one.rateMonthly, 0);
  assert.equal(one.totalInterest, 0);
  assert.equal(one.monthly, 1_500_000);
  const three = F.quotePaylater({ items: [{ name: "A", price: 1_200_000 }], tenor: 3 });
  assert.equal(three.monthly, 412_060);
  assert.ok(three.totalInterest > 0);
  assert.throws(() => F.quotePaylater({ items: [{ name: "A", price: 1 }], tenor: 2 }), /tenor/);
});

test("settlement quote: remaining principal + 1% penalty, interest waived", () => {
  const q = F.settlementQuote([
    { principal: 4_000_000, interest: 100_000 },
    { principal: 4_100_000, interest: 40_000 },
  ]);
  assert.equal(q.remainingPrincipal, 8_100_000);
  assert.equal(q.penalty, 81_000);
  assert.equal(q.total, 8_181_000);
  assert.equal(q.waivedInterest, 140_000);
});

test("profile-first: no limit before approval, formula after", () => {
  assert.deepEqual(F.profileLimits(7_000_000), { loans: 35_000_000, paylater: 7_000_000 });
  assert.deepEqual(F.profileLimits(20_000_000), { loans: 50_000_000, paylater: 10_000_000 });
  assert.deepEqual(F.profileLimits(3_700_000), { loans: 18_500_000, paylater: 3_500_000 });
  const low = F.scoreProfile({ name: "Budi Demo", job: "Freelancer", income: 1_500_000, city: "Bekasi" });
  assert.equal(low.approved, false);
  assert.deepEqual(low.limits, { loans: 0, paylater: 0 });
  const ok = F.scoreProfile({ name: "Budi Demo", job: "Karyawan swasta", income: 7_000_000, city: "Bekasi" });
  assert.equal(ok.approved, true);
  assert.equal(ok.limits.loans, 35_000_000);
  assert.ok(ok.creditScore > 0);
});
