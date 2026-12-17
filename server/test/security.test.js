const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
process.env.CLIENT_SECRET_KEY = "test-secret";
process.env.RAZORPAY_KEY_ID = "test-key";
process.env.RAZORPAY_KEY_SECRET = "test-payment-secret";
const User = require("../models/User");
const { requireOwner, requireAdmin } = require("../helpers/security");
const { authMiddleware } = require("../controllers/auth/auth-controller");
function response() { return { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } }; }
test("ownership rejects mismatched IDs in body and route", () => {
  for (const req of [{ user: { id: "a" }, body: { userId: "b" }, params: {} }, { user: { id: "a" }, body: {}, params: { userId: "b" } }]) {
    const res = response(); requireOwner(req, res, () => assert.fail("allowed")); assert.equal(res.statusCode, 403);
  }
  let passed = false; requireOwner({ user: { id: "a" }, body: { userId: "a" }, params: {} }, response(), () => { passed = true; }); assert.ok(passed);
});
test("admin guard rejects ordinary users", () => {
  const res = response(); requireAdmin({ user: { role: "user" } }, res, () => assert.fail("allowed")); assert.equal(res.statusCode, 403);
});
test("only access tokens with the current password version authenticate", async () => {
  const original = User.findById; const user = { _id: "abc", password: "hashed", role: "admin", email: "a@b.test", userName: "A" };
  User.findById = async () => user;
  try {
    const version = crypto.createHash("sha256").update(user.password).digest("hex");
    for (const [purpose, tokenVersion, allowed] of [["access", version, true], ["refresh", version, false], ["reset", version, false], ["access", "old", false]]) {
      const token = jwt.sign({ id: "abc", purpose, version: tokenVersion }, process.env.CLIENT_SECRET_KEY);
      const req = { headers: { authorization: `Bearer ${token}` } }; const res = response(); let passed = false;
      await authMiddleware(req, res, () => { passed = true; }); assert.equal(passed, allowed); if (allowed) assert.equal(req.user.role, "admin"); else assert.equal(res.statusCode, 401);
    }
  } finally { User.findById = original; }
});
test("payment confirmation rejects missing and invalid signatures", async () => {
  const Order = require("../models/Order");
  const { capturePayment } = require("../controllers/shop/order-controller");
  let res = response(); await capturePayment({ body: {}, user: { id: "u" } }, res); assert.equal(res.statusCode, 400);
  const original = Order.findOne; Order.findOne = async () => ({ totalAmount: 100, paymentStatus: "pending" });
  try { res = response(); await capturePayment({ user: { id: "u" }, body: { orderId: "o", paymentId: "p", razorpayOrderId: "r", signature: "a".repeat(64) } }, res); assert.equal(res.statusCode, 400); }
  finally { Order.findOne = original; }
});
