"use strict";
/** Pure finance logic for ChainlyFinance (demo). No dependencies, integer rupiah. */

const RATES = { motor: 0.0149, elektronik: 0.0199, tunai: 0.0249 }; // per month
const PAYLATER_RATE = 0.015; // per month, tenor > 1
const LIMITS = { loan: 50_000_000, paylater: 10_000_000 };
const MAX_DTI = 0.40;
const SETTLE_PENALTY = 0.01; // 1% of remaining principal

const CATALOG = [
  { id: "motor-matic-110", kind: "motor", name: "Motor Matic 110cc", price: 18_500_000, tenorOptions: [12, 18, 24, 36] },
  { id: "motor-matic-125", kind: "motor", name: "Motor Matic 125cc", price: 24_900_000, tenorOptions: [12, 18, 24, 36] },
  { id: "motor-sport-150", kind: "motor", name: "Motor Sport 150cc", price: 36_500_000, tenorOptions: [12, 24, 36, 48] },
  { id: "elektronik-hp", kind: "elektronik", name: "Smartphone 256GB", price: 4_999_000, tenorOptions: [6, 12, 18, 24] },
  { id: "elektronik-laptop", kind: "elektronik", name: "Laptop 14 inci 16GB RAM", price: 9_499_000, tenorOptions: [6, 12, 18, 24] },
  { id: "elektronik-tv", kind: "elektronik", name: "Smart TV 43 inci 4K", price: 5_299_000, tenorOptions: [6, 12, 18, 24] },
  { id: "elektronik-kulkas", kind: "elektronik", name: "Kulkas 2 Pintu Inverter", price: 4_199_000, tenorOptions: [6, 12, 18] },
  { id: "tunai-5jt", kind: "tunai", name: "Pinjaman Tunai Rp5 juta", price: 5_000_000, tenorOptions: [6, 12, 18, 24] },
  { id: "tunai-10jt", kind: "tunai", name: "Pinjaman Tunai Rp10 juta", price: 10_000_000, tenorOptions: [6, 12, 18, 24] },
  { id: "paylater-1", kind: "paylater", name: "ChainlyPayLater — bayar 1 bulan 0%", price: 0, tenorOptions: [1, 3, 6, 12] },
];

const MIN_PROFILE_INCOME = 2_000_000;
/** Profile-first onboarding: no limit until application approved.
 *  Loans limit = min(Rp50jt, 5x income), PayLater = min(Rp10jt, 1x income),
 *  rounded down to nearest Rp500rb. Income < Rp2jt -> rejected. */
function profileLimits(income) {
  const round500k = (v) => Math.floor(v / 500_000) * 500_000;
  return { loans: Math.min(LIMITS.loan, round500k(income * 5)),
           paylater: Math.min(LIMITS.paylater, round500k(income)) };
}
function scoreProfile({ name, job, income, city } = {}) {
  income = Math.round(Number(income) || 0);
  const reasons = [];
  if (!name || String(name).trim().length < 2) reasons.push("nama wajib diisi");
  if (!job || String(job).trim().length < 2) reasons.push("pekerjaan wajib diisi");
  if (!city || String(city).trim().length < 2) reasons.push("kota domisili wajib diisi");
  if (income < MIN_PROFILE_INCOME)
    reasons.push("penghasilan di bawah Rp2.000.000/bulan — limit belum bisa diberikan");
  const approved = reasons.length === 0;
  return { approved, reasons, income,
    limits: approved ? profileLimits(income) : { loans: 0, paylater: 0 },
    creditScore: approved ? Math.min(780, 650 + Math.round(income / 1_000_000) * 8) : 0 };
}

function fail(msg, code = 400) { const e = new Error(msg); e.status = code; throw e; }
function posInt(v, name) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) fail(`${name} harus angka positif`);
  return n;
}

/** Annuity monthly payment: P*r/(1-(1+r)^-n). r=0 -> P/n. Rounded to rupiah. */
function annuity(principal, rateMonthly, tenor) {
  if (rateMonthly === 0) return Math.round(principal / tenor);
  return Math.round((principal * rateMonthly) / (1 - Math.pow(1 + rateMonthly, -tenor)));
}

/** Amortisation schedule; amounts sum exactly to totalPay (last row adjusted). */
function buildSchedule(principal, rateMonthly, tenor, startDate = new Date()) {
  const monthly = annuity(principal, rateMonthly, tenor);
  const schedule = [];
  let balance = principal;
  for (let i = 1; i <= tenor; i++) {
    const interest = Math.round(balance * rateMonthly);
    let principalPart, amount;
    if (i === tenor) { principalPart = balance; amount = balance + interest; }
    else { amount = monthly; principalPart = amount - interest; }
    balance -= principalPart;
    const due = new Date(startDate); due.setMonth(due.getMonth() + i);
    schedule.push({
      no: i, dueDate: due.toISOString().slice(0, 10),
      amount, principal: principalPart, interest, balanceAfter: Math.max(balance, 0),
    });
  }
  return schedule;
}

function simulateLoan({ kind, price, dp = 0, tenor } = {}) {
  if (!(kind in RATES)) fail(`kind harus salah satu: ${Object.keys(RATES).join(", ")}`);
  price = posInt(price, "price"); tenor = posInt(tenor, "tenor");
  dp = Math.max(0, Math.round(Number(dp) || 0));
  if (tenor > 60) fail("tenor maksimum 60 bulan");
  if (dp >= price) fail("dp harus lebih kecil dari harga");
  const principal = price - dp;
  if (principal > LIMITS.loan) fail(`plafon pinjaman maksimum Rp${LIMITS.loan.toLocaleString("id-ID")}`);
  const rateMonthly = RATES[kind];
  const schedule = buildSchedule(principal, rateMonthly, tenor);
  const totalPay = schedule.reduce((s, r) => s + r.amount, 0);
  return {
    kind, price, dp, tenor, principal, rateMonthly,
    monthly: schedule[0].amount, totalPay,
    totalInterest: totalPay - principal, schedule,
  };
}

/** Scoring: approve iff DTI (existing + new monthly) / income <= 40%. */
function scoreLoan({ income, monthly, existingMonthly = 0, job } = {}) {
  income = Number(income) || 0;
  const reasons = [];
  if (!job || String(job).trim().length < 2) reasons.push("pekerjaan wajib diisi");
  if (income <= 0) reasons.push("penghasilan wajib diisi");
  const dti = income > 0 ? (existingMonthly + monthly) / income : 1;
  if (income > 0 && dti > MAX_DTI)
    reasons.push(`DTI ${(dti * 100).toFixed(1)}% melebihi batas 40%`);
  const score = Math.max(300, Math.min(850, Math.round(850 - dti * 500 - (reasons.length ? 60 : 0))));
  return { approved: reasons.length === 0, dti: Number(dti.toFixed(4)), score, reasons };
}

function quotePaylater({ items, tenor } = {}) {
  if (!Array.isArray(items) || !items.length) fail("items wajib diisi");
  tenor = posInt(tenor, "tenor");
  if (![1, 3, 6, 12].includes(tenor)) fail("tenor paylater harus 1, 3, 6, atau 12 bulan");
  const norm = items.map((it) => ({
    name: String(it.name || "Produk").slice(0, 120),
    price: posInt(it.price, "items[].price"),
    qty: Math.max(1, Math.round(Number(it.qty) || 1)),
  }));
  const total = norm.reduce((s, it) => s + it.price * it.qty, 0);
  const rateMonthly = tenor === 1 ? 0 : PAYLATER_RATE;
  const schedule = buildSchedule(total, rateMonthly, tenor);
  const totalPay = schedule.reduce((s, r) => s + r.amount, 0);
  return { items: norm, tenor, total, rateMonthly, monthly: schedule[0].amount,
           totalPay, totalInterest: totalPay - total, schedule };
}

/** Early settlement: remaining principal + 1% penalty; future interest waived. */
function settlementQuote(unpaidRows) {
  const remainingPrincipal = unpaidRows.reduce((s, r) => s + r.principal, 0);
  const waivedInterest = unpaidRows.reduce((s, r) => s + r.interest, 0);
  const penalty = Math.round(remainingPrincipal * SETTLE_PENALTY);
  return { remainingPrincipal, penalty, waivedInterest,
           total: remainingPrincipal + penalty, installmentsLeft: unpaidRows.length };
}

module.exports = { RATES, PAYLATER_RATE, LIMITS, MAX_DTI, SETTLE_PENALTY, CATALOG,
                   MIN_PROFILE_INCOME, profileLimits, scoreProfile,
                   annuity, buildSchedule, simulateLoan, scoreLoan, quotePaylater,
                   settlementQuote, fail };
