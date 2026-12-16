import test from "node:test";
import assert from "node:assert/strict";

process.env.APP_ACCESS_PASSWORD = "workspace-test-password";
process.env.SESSION_SECRET = "test-session-secret-with-at-least-32-characters";
process.env.NETLIFY_DEV = "true";

const { handler } = await import("../netlify/functions/api.mjs");

function request({ method = "GET", path, headers = {}, body } = {}) {
  return handler({
    httpMethod: method,
    path,
    headers: {
      host: "workspace.test",
      origin: "https://workspace.test",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
  });
}

test("login issues a signed session cookie and session endpoint accepts it", async () => {
  const login = await request({
    method: "POST",
    path: "/api/auth/login",
    body: { password: process.env.APP_ACCESS_PASSWORD },
  });
  assert.equal(login.statusCode, 200);
  assert.match(login.headers["Set-Cookie"], /HttpOnly/);
  assert.match(login.headers["Set-Cookie"], /SameSite=Strict/);

  const cookie = login.headers["Set-Cookie"].split(";")[0];
  const session = await request({
    path: "/api/auth/session",
    headers: { cookie },
  });
  assert.deepEqual(JSON.parse(session.body), { authenticated: true });
});

test("login rejects a wrong password and cross-origin writes", async () => {
  const wrongPassword = await request({
    method: "POST",
    path: "/api/auth/login",
    body: { password: "incorrect" },
  });
  assert.equal(wrongPassword.statusCode, 401);

  const crossOrigin = await request({
    method: "POST",
    path: "/api/auth/login",
    headers: { origin: "https://attacker.test" },
    body: { password: process.env.APP_ACCESS_PASSWORD },
  });
  assert.equal(crossOrigin.statusCode, 403);
});

test("protected API endpoints reject requests without a session", async () => {
  const response = await request({ path: "/api/parties" });
  assert.equal(response.statusCode, 401);

  const invoiceRelations = await request({
    method: "POST",
    path: "/api/invoice-relations",
    body: { records: [{ selfMadeInvoice: "SM-1", actualInvoice: "INV-1" }] },
  });
  assert.equal(invoiceRelations.statusCode, 401);
});

test("CBS import accepts only the CBS browser origins and requires a one-time bearer token", async () => {
  const preflight = await request({
    method: "OPTIONS",
    path: "/api/cbs/import",
    headers: { origin: "https://cbsvim.lines.coscoshipping.com" },
  });
  assert.equal(preflight.statusCode, 200);
  assert.equal(preflight.headers["Access-Control-Allow-Origin"], "https://cbsvim.lines.coscoshipping.com");
  assert.match(preflight.headers["Access-Control-Allow-Headers"], /Authorization/);

  const missingToken = await request({
    method: "POST",
    path: "/api/cbs/import",
    headers: { origin: "https://cbsvim.lines.coscoshipping.com" },
    body: { records: [{ UUID: "uuid-1" }] },
  });
  assert.equal(missingToken.statusCode, 401);

  const rejectedOrigin = await request({
    method: "POST",
    path: "/api/cbs/import",
    headers: { origin: "https://attacker.test" },
    body: { records: [{ UUID: "uuid-1" }] },
  });
  assert.equal(rejectedOrigin.statusCode, 403);
});

test("FinanceQueryEP import accepts only FCMS origin and requires a one-time bearer token", async () => {
  const preflight = await request({
    method: "OPTIONS",
    path: "/api/finance-ep/import",
    headers: { origin: "https://fcms.lines.coscoshipping.com" },
  });
  assert.equal(preflight.statusCode, 200);
  assert.equal(preflight.headers["Access-Control-Allow-Origin"], "https://fcms.lines.coscoshipping.com");
  assert.match(preflight.headers["Access-Control-Allow-Headers"], /Authorization/);

  const missingToken = await request({
    method: "POST",
    path: "/api/finance-ep/import",
    headers: { origin: "https://fcms.lines.coscoshipping.com" },
    body: { records: [{ "Doc No": "EP-1" }] },
  });
  assert.equal(missingToken.statusCode, 401);

  const rejectedOrigin = await request({
    method: "POST",
    path: "/api/finance-ep/import",
    headers: { origin: "https://attacker.test" },
    body: { records: [{ "Doc No": "EP-1" }] },
  });
  assert.equal(rejectedOrigin.statusCode, 403);
});

test("Invoice Pool import accepts only FCMS origin and requires a one-time bearer token", async () => {
  const preflight = await request({
    method: "OPTIONS",
    path: "/api/invoice-pool/import",
    headers: { origin: "https://fcms.lines.coscoshipping.com" },
  });
  assert.equal(preflight.statusCode, 200);
  assert.equal(preflight.headers["Access-Control-Allow-Origin"], "https://fcms.lines.coscoshipping.com");
  assert.match(preflight.headers["Access-Control-Allow-Headers"], /Authorization/);

  const missingToken = await request({
    method: "POST",
    path: "/api/invoice-pool/import",
    headers: { origin: "https://fcms.lines.coscoshipping.com" },
    body: { records: [{ "Inv No#": "INV-1" }] },
  });
  assert.equal(missingToken.statusCode, 401);

  const rejectedOrigin = await request({
    method: "POST",
    path: "/api/invoice-pool/import",
    headers: { origin: "https://attacker.test" },
    body: { records: [{ "Inv No#": "INV-1" }] },
  });
  assert.equal(rejectedOrigin.statusCode, 403);
});
