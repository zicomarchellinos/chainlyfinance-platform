"use strict";
/** SQLite persistence (node:sqlite, built into Node >=22). Demo data only. */
const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");
const F = require("./finance");

const DEMO_EMAIL = "chainly@chainly.id";
const DEMO_PASSWORD = "chainly-demo";
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
const now = () => new Date().toISOString();
const id = (p) => p + crypto.randomBytes(5).toString("hex").toUpperCase();

function createDb(path = process.env.CHAINLYFINANCE_DB || ":memory:") {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT, name TEXT,
      bank_account_ref TEXT, bank_balance INTEGER NOT NULL DEFAULT 0,
      paylater_limit INTEGER NOT NULL DEFAULT ${F.LIMITS.paylater});
    CREATE TABLE IF NOT EXISTS loans(
      id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, item TEXT, price INTEGER,
      dp INTEGER, principal INTEGER, rate_monthly REAL, tenor INTEGER,
      monthly INTEGER, status TEXT, score INTEGER, dti REAL, created_at TEXT);
    CREATE TABLE IF NOT EXISTS installments(
      id TEXT PRIMARY KEY, loan_id TEXT, no INTEGER, due_date TEXT,
      amount INTEGER, principal INTEGER, interest INTEGER,
      status TEXT DEFAULT 'unpaid', paid_at TEXT);
    CREATE TABLE IF NOT EXISTS disbursements(
      id TEXT PRIMARY KEY, loan_id TEXT, to_ref TEXT, amount INTEGER,
      channel TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS paylater_orders(
      id TEXT PRIMARY KEY, user_id TEXT, items TEXT, total INTEGER,
      rate_monthly REAL, tenor INTEGER, monthly INTEGER, status TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS paylater_installments(
      id TEXT PRIMARY KEY, order_id TEXT, no INTEGER, due_date TEXT,
      amount INTEGER, principal INTEGER, interest INTEGER,
      status TEXT DEFAULT 'unpaid', paid_at TEXT);
    CREATE TABLE IF NOT EXISTS finance_profiles(
      user_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'none',
      applied_at TEXT, approved_at TEXT, name TEXT, job TEXT, income INTEGER,
      city TEXT, loans_limit INTEGER NOT NULL DEFAULT 0,
      paylater_limit INTEGER NOT NULL DEFAULT 0,
      credit_score INTEGER NOT NULL DEFAULT 0, reason TEXT);
    CREATE TABLE IF NOT EXISTS notifications(
      id TEXT PRIMARY KEY, user_id TEXT, title TEXT, body TEXT,
      read INTEGER DEFAULT 0, created_at TEXT);
  `);

  const tx = (fn) => { db.exec("BEGIN IMMEDIATE"); try { const r = fn(); db.exec("COMMIT"); return r; }
                       catch (e) { db.exec("ROLLBACK"); throw e; } };
  const notify = (userId, title, body) => db.prepare(
    "INSERT INTO notifications VALUES(?,?,?,?,0,?)").run(id("NTF-"), userId, title, body, now());

  function seed() {
    if (db.prepare("SELECT id FROM users WHERE email=?").get(DEMO_EMAIL)) return;
    const uid = "USR-DEMO";
    // Profil baru mulai bersih: tanpa saldo, pinjaman, tagihan, atau limit contoh.
    // Limit baru muncul setelah pengajuan profil disetujui (applyProfile).
    db.prepare("INSERT INTO users VALUES(?,?,?,?,?,?,?)").run(uid, DEMO_EMAIL, hash(DEMO_PASSWORD),
      "Pengguna Demo Chainly", "CB-8808001234", 0, 0);
    notify(uid, "Selamat datang di ChainlyFinance",
      "Profil baru belum punya limit. Ajukan profil dulu; setelah disetujui limit ChainlyLoans & ChainlyPayLater baru muncul. Demo fiktif.");
  }

  function insertLoan(uid, s) {
    const loanId = id("LN-");
    db.prepare("INSERT INTO loans VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(loanId, uid, s.kind,
      s.item || s.kind, s.price, s.dp, s.principal, s.rateMonthly, s.tenor, s.monthly,
      "active", s.score ?? null, s.dti ?? null, now());
    const ins = db.prepare("INSERT INTO installments VALUES(?,?,?,?,?,?,?,'unpaid',NULL)");
    for (const r of s.schedule) ins.run(id("INS-"), loanId, r.no, r.dueDate, r.amount, r.principal, r.interest);
    return loanId;
  }
  function insertPaylater(uid, q) {
    const oid = id("PL-");
    db.prepare("INSERT INTO paylater_orders VALUES(?,?,?,?,?,?,?,?,?)").run(oid, uid,
      JSON.stringify(q.items), q.total, q.rateMonthly, q.tenor, q.monthly, "active", now());
    const ins = db.prepare("INSERT INTO paylater_installments VALUES(?,?,?,?,?,?,?,'unpaid',NULL)");
    for (const r of q.schedule) ins.run(id("PINS-"), oid, r.no, r.dueDate, r.amount, r.principal, r.interest);
    return oid;
  }

  const getUser = (uid) => db.prepare(
    "SELECT id,email,name,bank_account_ref AS bankAccountRef,bank_balance AS bankBalance,paylater_limit AS paylaterLimit FROM users WHERE id=?").get(uid);
  const login = (email, password) => {
    const u = db.prepare("SELECT * FROM users WHERE email=?").get(String(email || "").toLowerCase());
    if (!u || u.password_hash !== hash(String(password || ""))) F.fail("email atau kata sandi salah", 401);
    return getUser(u.id);
  };
  const loanRow = (r) => r && ({ id: r.id, kind: r.kind, item: r.item, price: r.price, dp: r.dp,
    principal: r.principal, rateMonthly: r.rate_monthly, tenor: r.tenor, monthly: r.monthly,
    status: r.status, score: r.score, dti: r.dti, createdAt: r.created_at });
  const instRows = (table, fk, key) => db.prepare(
    `SELECT id,no,due_date AS dueDate,amount,principal,interest,status,paid_at AS paidAt FROM ${table} WHERE ${fk}=? ORDER BY no`).all(key);

  function getLoan(uid, loanId) {
    const r = db.prepare("SELECT * FROM loans WHERE id=? AND user_id=?").get(loanId, uid);
    if (!r) F.fail("pinjaman tidak ditemukan", 404);
    return { ...loanRow(r), schedule: instRows("installments", "loan_id", loanId),
      disbursement: db.prepare("SELECT id,to_ref AS toRef,amount,channel,created_at AS createdAt FROM disbursements WHERE loan_id=?").get(loanId) || null };
  }
  const listLoans = (uid) => db.prepare("SELECT * FROM loans WHERE user_id=? ORDER BY created_at DESC").all(uid)
    .map((r) => ({ ...loanRow(r),
      paidCount: db.prepare("SELECT COUNT(*) c FROM installments WHERE loan_id=? AND status='paid'").get(r.id).c,
      remaining: db.prepare("SELECT COALESCE(SUM(amount),0) s FROM installments WHERE loan_id=? AND status='unpaid'").get(r.id).s }));

  function existingMonthly(uid) {
    const a = db.prepare("SELECT COALESCE(SUM(monthly),0) s FROM loans WHERE user_id=? AND status='active'").get(uid).s;
    const b = db.prepare("SELECT COALESCE(SUM(monthly),0) s FROM paylater_orders WHERE user_id=? AND status='active'").get(uid).s;
    return a + b;
  }

  function getProfile(uid) {
    const r = db.prepare("SELECT * FROM finance_profiles WHERE user_id=?").get(uid);
    if (!r) return { status: "none", appliedAt: null, approvedAt: null,
      limits: { loans: 0, paylater: 0 }, creditScore: 0, reason: null };
    return { status: r.status, appliedAt: r.applied_at, approvedAt: r.approved_at,
      name: r.name, job: r.job, income: r.income, city: r.city,
      limits: { loans: r.loans_limit, paylater: r.paylater_limit },
      creditScore: r.credit_score, reason: r.reason };
  }
  function applyProfile(uid, input = {}) {
    const verdict = F.scoreProfile(input);
    const at = now();
    db.prepare(`INSERT INTO finance_profiles VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET status=excluded.status,
        applied_at=excluded.applied_at, approved_at=excluded.approved_at,
        name=excluded.name, job=excluded.job, income=excluded.income,
        city=excluded.city, loans_limit=excluded.loans_limit,
        paylater_limit=excluded.paylater_limit,
        credit_score=excluded.credit_score, reason=excluded.reason`)
      .run(uid, verdict.approved ? "approved" : "rejected", at,
        verdict.approved ? at : null, String(input.name || ""), String(input.job || ""),
        verdict.income, String(input.city || ""), verdict.limits.loans,
        verdict.limits.paylater, verdict.creditScore,
        verdict.reasons.join("; ") || null);
    db.prepare("UPDATE users SET paylater_limit=? WHERE id=?")
      .run(verdict.limits.paylater, uid);
    notify(uid, verdict.approved ? "Profil disetujui — limit aktif" : "Pengajuan profil belum disetujui",
      verdict.approved
        ? `Limit ChainlyLoans Rp${verdict.limits.loans.toLocaleString("id-ID")} & PayLater Rp${verdict.limits.paylater.toLocaleString("id-ID")} (demo).`
        : verdict.reasons.join("; "));
    return { ...verdict, profile: getProfile(uid) };
  }
  function requireApprovedProfile(uid) {
    const profile = getProfile(uid);
    if (profile.status !== "approved")
      F.fail("ajukan profil ChainlyFinance dulu — limit muncul setelah disetujui", 403);
    return profile;
  }

  function applyLoan(uid, input) {
    const profile = requireApprovedProfile(uid);
    const sim = F.simulateLoan(input);
    if (sim.principal > profile.limits.loans)
      F.fail(`pokok melebihi limit ChainlyLoans Rp${profile.limits.loans.toLocaleString("id-ID")}`, 402);
    const verdict = F.scoreLoan({ income: input.income, job: input.job,
      monthly: sim.monthly, existingMonthly: existingMonthly(uid) });
    if (!verdict.approved) return { approved: false, ...verdict, simulation: sim };
    return tx(() => {
      const loanId = insertLoan(uid, { ...sim, item: input.item || sim.kind,
        score: verdict.score, dti: verdict.dti });
      const user = getUser(uid);
      const disb = { id: id("DSB-"), loanId, toRef: user.bankAccountRef,
        amount: sim.principal, channel: "ChainlyBank", createdAt: now() };
      db.prepare("INSERT INTO disbursements VALUES(?,?,?,?,?,?)")
        .run(disb.id, loanId, disb.toRef, disb.amount, disb.channel, disb.createdAt);
      if (sim.kind === "tunai") // cash loan lands in the ChainlyBank balance
        db.prepare("UPDATE users SET bank_balance=bank_balance+? WHERE id=?").run(sim.principal, uid);
      notify(uid, "Pinjaman disetujui",
        `${input.item || sim.kind} Rp${sim.principal.toLocaleString("id-ID")} dicairkan via ChainlyBank (${disb.toRef}).`);
      return { approved: true, ...verdict, loan: getLoan(uid, loanId), disbursement: disb };
    });
  }

  /** Atomic: debit ChainlyBank balance + mark installment paid, or nothing. */
  function payNext(uid, table, fk, parentTable, parentId, amount) {
    return tx(() => {
      const parent = db.prepare(`SELECT * FROM ${parentTable} WHERE id=? AND user_id=?`).get(parentId, uid);
      if (!parent) F.fail("data tidak ditemukan", 404);
      const next = db.prepare(
        `SELECT * FROM ${table} WHERE ${fk}=? AND status='unpaid' ORDER BY no LIMIT 1`).get(parentId);
      if (!next) F.fail("tidak ada cicilan tersisa", 409);
      if (amount != null && Number(amount) < next.amount)
        F.fail(`nominal kurang dari cicilan Rp${next.amount.toLocaleString("id-ID")}`);
      const user = getUser(uid);
      if (user.bankBalance < next.amount)
        F.fail("saldo ChainlyBank tidak cukup", 402);
      db.prepare("UPDATE users SET bank_balance=bank_balance-? WHERE id=?").run(next.amount, uid);
      db.prepare(`UPDATE ${table} SET status='paid', paid_at=? WHERE id=?`).run(now(), next.id);
      const left = db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE ${fk}=? AND status='unpaid'`).get(parentId).c;
      if (left === 0) db.prepare(`UPDATE ${parentTable} SET status='lunas' WHERE id=?`).run(parentId);
      notify(uid, "Cicilan terbayar",
        `Rp${next.amount.toLocaleString("id-ID")} didebit dari ChainlyBank ${user.bankAccountRef}.`);
      return { paid: { no: next.no, amount: next.amount, dueDate: next.due_date },
               installmentsLeft: left, bankBalance: getUser(uid).bankBalance,
               status: left === 0 ? "lunas" : "active" };
    });
  }

  function settleLoan(uid, loanId, quoteOnly) {
    const loan = getLoan(uid, loanId);
    const unpaid = loan.schedule.filter((r) => r.status === "unpaid");
    if (!unpaid.length) F.fail("pinjaman sudah lunas", 409);
    const quote = F.settlementQuote(unpaid);
    if (quoteOnly) return { quote, paid: false };
    return tx(() => {
      const user = getUser(uid);
      if (user.bankBalance < quote.total) F.fail("saldo ChainlyBank tidak cukup untuk pelunasan", 402);
      db.prepare("UPDATE users SET bank_balance=bank_balance-? WHERE id=?").run(quote.total, uid);
      db.prepare("UPDATE installments SET status='paid', paid_at=? WHERE loan_id=? AND status='unpaid'").run(now(), loanId);
      db.prepare("UPDATE loans SET status='lunas' WHERE id=?").run(loanId);
      notify(uid, "Pinjaman lunas", `Pelunasan dipercepat Rp${quote.total.toLocaleString("id-ID")} berhasil.`);
      return { quote, paid: true, bankBalance: getUser(uid).bankBalance, loan: getLoan(uid, loanId) };
    });
  }

  function paylaterState(uid) {
    const user = { paylaterLimit: getProfile(uid).limits.paylater };
    const used = db.prepare(`SELECT COALESCE(SUM(pi.principal),0) s FROM paylater_installments pi
      JOIN paylater_orders po ON po.id=pi.order_id
      WHERE po.user_id=? AND pi.status='unpaid'`).get(uid).s;
    return { limit: user.paylaterLimit, used, available: user.paylaterLimit - used };
  }
  function checkoutPaylater(uid, input) {
    requireApprovedProfile(uid);
    const q = F.quotePaylater(input);
    const state = paylaterState(uid);
    if (q.total > state.available)
      F.fail(`melebihi limit PayLater tersisa Rp${state.available.toLocaleString("id-ID")}`, 402);
    return tx(() => {
      const oid = insertPaylater(uid, q);
      notify(uid, "ChainlyPayLater aktif",
        `Belanja ChainlyMarketplace Rp${q.total.toLocaleString("id-ID")} dicicil ${q.tenor} bulan.`);
      return { order: getPaylaterOrder(uid, oid), ...paylaterState(uid) };
    });
  }
  function getPaylaterOrder(uid, oid) {
    const r = db.prepare("SELECT * FROM paylater_orders WHERE id=? AND user_id=?").get(oid, uid);
    if (!r) F.fail("pesanan PayLater tidak ditemukan", 404);
    return { id: r.id, items: JSON.parse(r.items), total: r.total, rateMonthly: r.rate_monthly,
      tenor: r.tenor, monthly: r.monthly, status: r.status, createdAt: r.created_at,
      schedule: instRows("paylater_installments", "order_id", oid) };
  }
  const listPaylater = (uid) => db.prepare(
    "SELECT id FROM paylater_orders WHERE user_id=? ORDER BY created_at DESC").all(uid)
    .map((r) => getPaylaterOrder(uid, r.id));

  function bills(uid) {
    const loans = db.prepare(`SELECT 'loan' AS type, l.id AS refId, l.item AS label,
      i.no, i.due_date AS dueDate, i.amount FROM installments i JOIN loans l ON l.id=i.loan_id
      WHERE l.user_id=? AND i.status='unpaid'`).all(uid);
    const pl = db.prepare(`SELECT 'paylater' AS type, po.id AS refId, 'ChainlyPayLater' AS label,
      pi.no, pi.due_date AS dueDate, pi.amount FROM paylater_installments pi
      JOIN paylater_orders po ON po.id=pi.order_id
      WHERE po.user_id=? AND pi.status='unpaid'`).all(uid);
    return [...loans, ...pl].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }
  const notifications = (uid) => db.prepare(
    "SELECT id,title,body,read,created_at AS createdAt FROM notifications WHERE user_id=? ORDER BY created_at DESC").all(uid);

  function creditScore(uid) {
    const paid = db.prepare(`SELECT (SELECT COUNT(*) FROM installments i JOIN loans l ON l.id=i.loan_id WHERE l.user_id=? AND i.status='paid')
      + (SELECT COUNT(*) FROM paylater_installments pi JOIN paylater_orders po ON po.id=pi.order_id WHERE po.user_id=? AND pi.status='paid') c`).get(uid, uid).c;
    const active = db.prepare("SELECT COUNT(*) c FROM loans WHERE user_id=? AND status='active'").get(uid).c;
    const profile = getProfile(uid);
    if (profile.status !== "approved")
      return { score: 0, grade: "Belum mengajukan", paidInstallments: paid,
               activeLoans: active, profile, paylater: paylaterState(uid),
               note: "Skor & limit muncul setelah pengajuan profil disetujui. Skor demo fiktif, bukan SLIK OJK." };
    const score = Math.max(300, Math.min(850, profile.creditScore + paid * 5 - active * 5));
    const grade = score >= 750 ? "Sangat Baik" : score >= 680 ? "Baik" : score >= 600 ? "Cukup" : "Perlu Perhatian";
    return { score, grade, paidInstallments: paid, activeLoans: active,
             paylater: paylaterState(uid), note: "Skor demo fiktif, bukan SLIK OJK." };
  }

  seed();
  return { db, login, getUser, getProfile, applyProfile, applyLoan, listLoans, getLoan,
    payLoan: (uid, loanId, amount) => payNext(uid, "installments", "loan_id", "loans", loanId, amount),
    settleLoan, paylaterState, checkoutPaylater, listPaylater,
    payPaylater: (uid, oid, amount) => payNext(uid, "paylater_installments", "order_id", "paylater_orders", oid, amount),
    bills, notifications, creditScore };
}

module.exports = { createDb, DEMO_EMAIL, DEMO_PASSWORD };
