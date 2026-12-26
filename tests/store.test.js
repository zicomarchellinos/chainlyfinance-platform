"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDb } = require("../src/db");

test("pay installment with insufficient ChainlyBank balance: 402 and atomic", () => {
  const store = createDb(":memory:");
  const user = store.login("chainly@chainly.id", "chainly-demo");
  assert.equal(store.getProfile(user.id).status, "none");
  assert.equal(store.listLoans(user.id).length, 0);
  const prof = store.applyProfile(user.id,
    { name: "Budi Demo", job: "Karyawan swasta", income: 7_000_000, city: "Bekasi" });
  assert.equal(prof.approved, true);
  assert.deepEqual(prof.limits, { loans: 35_000_000, paylater: 7_000_000 });
  const applied = store.applyLoan(user.id,
    { kind: "motor", item: "Motor Matic 110cc", price: 18_500_000, dp: 3_500_000,
      tenor: 24, income: 20_000_000, job: "Karyawan swasta" });
  assert.equal(applied.approved, true);
  const motor = applied.loan;
  store.db.prepare("UPDATE users SET bank_balance=1000 WHERE id=?").run(user.id);
  assert.throws(() => store.payLoan(user.id, motor.id),
    (e) => e.status === 402 && /tidak cukup/.test(e.message));
  // nothing changed: balance intact, installment still unpaid
  assert.equal(store.getUser(user.id).bankBalance, 1000);
  const after = store.getLoan(user.id, motor.id);
  assert.equal(after.schedule.filter((r) => r.status === "paid").length, 0);
  // top up -> payment succeeds exactly once per call
  store.db.prepare("UPDATE users SET bank_balance=5000000 WHERE id=?").run(user.id);
  const paid = store.payLoan(user.id, motor.id);
  assert.equal(store.getUser(user.id).bankBalance, 5_000_000 - paid.paid.amount);
  assert.equal(store.getLoan(user.id, motor.id)
    .schedule.filter((r) => r.status === "paid").length, 1);
});
