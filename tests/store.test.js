"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDb } = require("../src/db");

test("pay installment with insufficient ChainlyBank balance: 402 and atomic", () => {
  const store = createDb(":memory:");
  const user = store.login("chainly@chainly.id", "chainly-demo");
  const motor = store.listLoans(user.id)[0];
  store.db.prepare("UPDATE users SET bank_balance=1000 WHERE id=?").run(user.id);
  assert.throws(() => store.payLoan(user.id, motor.id),
    (e) => e.status === 402 && /tidak cukup/.test(e.message));
  // nothing changed: balance intact, installment still unpaid
  assert.equal(store.getUser(user.id).bankBalance, 1000);
  const after = store.getLoan(user.id, motor.id);
  assert.equal(after.schedule.filter((r) => r.status === "paid").length, 3);
  // top up -> payment succeeds exactly once per call
  store.db.prepare("UPDATE users SET bank_balance=5000000 WHERE id=?").run(user.id);
  const paid = store.payLoan(user.id, motor.id);
  assert.equal(store.getUser(user.id).bankBalance, 5_000_000 - paid.paid.amount);
  assert.equal(store.getLoan(user.id, motor.id)
    .schedule.filter((r) => r.status === "paid").length, 4);
});
