"use strict";
/** ChainlyFinance backend — node:http only (no external deps, same pattern as
 *  sibling Chainly repos). Express-style route table below. Demo/fiktif. */
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const crypto = require("node:crypto");
const { createDb } = require("./src/db");
const F = require("./src/finance");

const store = createDb();
const PORT = process.env.PORT || 4184;
const INDEX = path.join(__dirname, "public", "index.html");
const sessions = new Map(); // token -> userId (demo, in-memory)

function json(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((r) => { let d = "";
    req.on("data", (c) => { d += c; if (d.length > 1e6) req.destroy(); });
    req.on("end", () => { try { r(JSON.parse(d || "{}")); } catch { r({}); } }); });
}
function auth(req) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const uid = sessions.get(token);
  if (!uid) F.fail("login diperlukan (ChainlySSO demo)", 401);
  return uid;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname, m = req.method;
  try {
    if (p === "/" || p === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(INDEX));
    }
    if (p === "/api/health") return json(res, 200, { ok: true, app: "chainlyfinance" });
    if (p === "/api/catalog" && m === "GET")
      return json(res, 200, { catalog: F.CATALOG, rates: F.RATES, limits: F.LIMITS,
        paylaterRate: F.PAYLATER_RATE });
    if (p === "/api/auth/login" && m === "POST") {
      const b = await body(req);
      const user = store.login(b.email, b.password);
      const token = crypto.randomBytes(24).toString("hex");
      sessions.set(token, user.id);
      return json(res, 200, { token, user });
    }
    if (p === "/api/loans/simulate" && m === "POST")
      return json(res, 200, F.simulateLoan(await body(req)));

    const uid = auth(req); // everything below needs login
    if (p === "/api/me" && m === "GET")
      return json(res, 200, { user: store.getUser(uid), profile: store.getProfile(uid) });
    if (p === "/api/profile" && m === "GET")
      return json(res, 200, { profile: store.getProfile(uid) });
    if (p === "/api/profile/apply" && m === "POST") {
      const r = store.applyProfile(uid, await body(req));
      return json(res, r.approved ? 201 : 422, r);
    }
    if (p === "/api/loans" && m === "GET") return json(res, 200, { loans: store.listLoans(uid) });
    if (p === "/api/loans/apply" && m === "POST") {
      const r = store.applyLoan(uid, await body(req));
      return json(res, r.approved ? 201 : 422, r);
    }
    let mm;
    if ((mm = p.match(/^\/api\/loans\/([^/]+)$/)) && m === "GET")
      return json(res, 200, { loan: store.getLoan(uid, mm[1]) });
    if ((mm = p.match(/^\/api\/loans\/([^/]+)\/pay$/)) && m === "POST") {
      const b = await body(req);
      return json(res, 200, store.payLoan(uid, mm[1], b.amount));
    }
    if ((mm = p.match(/^\/api\/loans\/([^/]+)\/settle$/)) && m === "POST") {
      const b = await body(req);
      return json(res, 200, store.settleLoan(uid, mm[1], b.quoteOnly === true));
    }
    if (p === "/api/paylater/limit" && m === "GET")
      return json(res, 200, store.paylaterState(uid));
    if (p === "/api/paylater/checkout" && m === "POST")
      return json(res, 201, store.checkoutPaylater(uid, await body(req)));
    if (p === "/api/paylater/orders" && m === "GET")
      return json(res, 200, { orders: store.listPaylater(uid) });
    if ((mm = p.match(/^\/api\/paylater\/orders\/([^/]+)\/pay$/)) && m === "POST") {
      const b = await body(req);
      return json(res, 200, store.payPaylater(uid, mm[1], b.amount));
    }
    if (p === "/api/bills" && m === "GET") {
      const bills = store.bills(uid);
      return json(res, 200, { bills, totalUpcoming: bills.reduce((s, b) => s + b.amount, 0) });
    }
    if (p === "/api/notifications" && m === "GET")
      return json(res, 200, { notifications: store.notifications(uid) });
    if (p === "/api/credit-score" && m === "GET")
      return json(res, 200, store.creditScore(uid));
    return json(res, 404, { error: "not found" });
  } catch (e) { return json(res, e.status || 400, { error: e.message }); }
});

if (require.main === module)
  server.listen(PORT, () => console.log("chainlyfinance on http://localhost:" + PORT));
module.exports = { server, store };
