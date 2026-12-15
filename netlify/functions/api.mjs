import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import pg from "pg";
import {
  findCombinedMatches,
  findInProcess,
  findMailRecords,
  insertSpecialPayments,
  lookupInvoices,
  normalizeAmount,
  parseInvoiceNumbers,
  queryInvoicePool,
  updateDeliveryNote,
  updateMailDetails,
} from "./lib/domain.mjs";

const { Pool } = pg;
const COOKIE_NAME = "tnaoc_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
let pool;

function getPool() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured in Netlify.");
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    });
  }
  return pool;
}

function json(statusCode, value, headers = {}) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
    body: JSON.stringify(value),
  };
}

function parseCookies(header = "") {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return index < 0
          ? [part, ""]
          : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }),
  );
}

function secretHash(value) {
  return createHash("sha256").update(value).digest();
}

function safeEqual(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

function configError() {
  if (!process.env.APP_ACCESS_PASSWORD || process.env.APP_ACCESS_PASSWORD.length < 16) {
    return "APP_ACCESS_PASSWORD must be configured with at least 16 characters.";
  }
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    return "SESSION_SECRET must be configured with at least 32 characters.";
  }
  return null;
}

function createSession() {
  const secret = process.env.SESSION_SECRET;
  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
      password: secretHash(process.env.APP_ACCESS_PASSWORD).toString("base64url"),
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function isAuthenticated(event) {
  const configProblem = configError();
  if (configProblem) throw new Error(configProblem);
  const token = parseCookies(event.headers?.cookie ?? "")[COOKIE_NAME];
  if (!token) return false;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return false;
  const expected = createHmac("sha256", process.env.SESSION_SECRET)
    .update(payload)
    .digest();
  let actual;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return false;
  }
  if (!safeEqual(expected, actual)) return false;
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  return decoded.exp > Date.now() / 1000 &&
    decoded.password === secretHash(process.env.APP_ACCESS_PASSWORD).toString("base64url");
}

function cookieHeader(value, maxAge) {
  const secure = process.env.NETLIFY_DEV === "true" ? "" : "; Secure";
  return `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function checkOrigin(event) {
  const headers = Object.fromEntries(
    Object.entries(event.headers ?? {}).map(([key, value]) => [key.toLocaleLowerCase("en-US"), value]),
  );
  const origin = headers.origin;
  if (!origin) return false;
  const host = headers.host;
  const forwardedHost = headers["x-forwarded-host"];
  try {
    const originHost = new URL(origin).host.toLocaleLowerCase("en-US");
    return [host, forwardedHost]
      .filter(Boolean)
      .some((value) => originHost === value.toLocaleLowerCase("en-US"));
  } catch {
    return false;
  }
}

function readBody(event) {
  if (!event.body) return {};
  const bytes = Buffer.byteLength(event.body, event.isBase64Encoded ? "base64" : "utf8");
  if (bytes > 5 * 1024 * 1024) throw new Error("Request is too large.");
  const text = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;
  const body = JSON.parse(text);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Request body must be a JSON object.");
  }
  return body;
}

function requestMethod(event) {
  return (event.httpMethod ?? event.requestContext?.http?.method ?? "GET").toUpperCase();
}

function requestPath(event) {
  const rawPath = event.path ?? event.rawUrl ?? "/";
  const path = rawPath.startsWith("http")
    ? new URL(rawPath).pathname
    : rawPath.split("?")[0];
  const functionPrefix = "/.netlify/functions/api";
  if (path.startsWith(functionPrefix)) {
    return `/api${path.slice(functionPrefix.length)}`.replace(/\/+$/, "") || "/api";
  }
  return path.replace(/\/+$/, "") || "/";
}

async function withClient(callback) {
  const client = await getPool().connect();
  try {
    return await callback(client);
  } finally {
    client.release();
  }
}

async function route(event) {
  const method = requestMethod(event);
  const path = requestPath(event);
  if (method !== "GET" && !checkOrigin(event)) {
    return json(403, { error: "Request origin was not accepted. Reload the app and try again." });
  }
  const body = method === "GET" ? {} : readBody(event);

  if (path === "/api/auth/login" && method === "POST") {
    const issue = configError();
    if (issue) return json(503, { error: issue });
    const supplied = typeof body.password === "string" ? body.password : "";
    if (!safeEqual(secretHash(supplied), secretHash(process.env.APP_ACCESS_PASSWORD))) {
      return json(401, { error: "Incorrect access password." });
    }
    return json(200, { authenticated: true }, {
      "Set-Cookie": cookieHeader(createSession(), SESSION_TTL_SECONDS),
    });
  }

  if (path === "/api/auth/session" && method === "GET") {
    const issue = configError();
    if (issue) return json(503, { error: issue });
    return json(200, { authenticated: isAuthenticated(event) });
  }

  if (path === "/api/auth/logout" && method === "POST") {
    return json(200, { authenticated: false }, { "Set-Cookie": cookieHeader("", 0) });
  }

  if (!isAuthenticated(event)) {
    return json(401, { error: "Please sign in to use the reimbursement workspace." });
  }

  if (path === "/api/parties" && method === "GET") {
    const values = await withClient(async (client) => {
      const { rows } = await client.query(`
        SELECT DISTINCT party
        FROM (
          SELECT "Vendor" AS party FROM "CBSInvoices"
          UNION ALL SELECT "Vender" FROM "InvoicePool"
          UNION ALL SELECT "Payee" FROM "FinanceQueryEP"
        ) AS parties
        WHERE party IS NOT NULL AND BTRIM(party) <> ''
        ORDER BY party
      `);
      return rows.map((row) => row.party);
    });
    return json(200, { values });
  }

  if (path === "/api/search" && method === "POST") {
    const invoices = parseInvoiceNumbers(body.invoices);
    const amount = body.amount === null || body.amount === undefined || String(body.amount).trim() === ""
      ? null
      : normalizeAmount(body.amount);
    if (body.amount && amount === null) throw new Error("Enter a valid finite amount, for example 1234.56.");
    const party = String(body.party ?? "").trim();
    if (!invoices.length && amount === null && !party) {
      throw new Error("Enter an amount, vendor/payee, or one or more invoice numbers.");
    }
    if (invoices.length > 200) throw new Error("Search no more than 200 invoice numbers at a time.");
    const rows = await withClient((client) =>
      findCombinedMatches(client, invoices, amount, party),
    );
    return json(200, { columns: [
      "Record type", "Record ID", "Invoice number", "Related invoice", "Amount",
      "Vendor / Payee", "FinanceQueryEP App", "CBS Status",
      "InvoicePool Reference Status", "QueryEP Doc No", "Paid Amt", "QueryEP Status",
      "SR Status", "Current stage", "Combined", "Mailing status", "Tracking #",
      "Mailed Date", "Note", "Current status",
    ], rows, partyAppliesToRegularOnly: Boolean(party) });
  }

  if (path === "/api/process" && method === "GET") {
    const rows = await withClient(findInProcess);
    return json(200, { columns: [
      "Record type", "Record ID", "Invoice number", "Related invoice", "Amount",
      "Vendor / Payee", "CBS Status", "InvoicePool Reference Status",
      "QueryEP Doc No", "Paid Amt", "QueryEP Status", "SR Status", "Current stage",
      "Combined", "Mailing status", "Tracking #", "Mailed Date", "Note",
      "Current status", "Next step",
    ], rows });
  }

  if (path === "/api/mail" && method === "GET") {
    const unmailedOnly = event.queryStringParameters?.unmailed === "true";
    const records = await withClient((client) => findMailRecords(client, unmailedOnly));
    return json(200, { records });
  }

  if (path === "/api/mail" && method === "POST") {
    const count = await withClient((client) =>
      updateMailDetails(client, body.targets, body.mailedDate, body.tracking),
    );
    return json(200, { count });
  }

  if (path === "/api/mail/note" && method === "PUT") {
    await withClient((client) => updateDeliveryNote(client, body.target, body.note));
    return json(200, { saved: true });
  }

  if (path === "/api/special-payments" && method === "POST") {
    const count = await withClient((client) => insertSpecialPayments(client, body.records));
    return json(200, { count });
  }

  if (path === "/api/invoice-pool/payees" && method === "GET") {
    const payees = await withClient(async (client) => {
      const { rows } = await client.query(
        'SELECT DISTINCT "Payee" AS payee FROM "FinanceQueryEP" WHERE "Payee" IS NOT NULL AND BTRIM("Payee") <> \'\' ORDER BY "Payee"',
      );
      return rows.map((row) => row.payee);
    });
    return json(200, { payees });
  }

  if (path === "/api/invoice-pool/query" && method === "POST") {
    const rows = await withClient((client) =>
      queryInvoicePool(client, body.payee, body.paymentStatus),
    );
    return json(200, { rows });
  }

  if (path === "/api/invoice-lookup" && method === "POST") {
    const rows = await withClient((client) => lookupInvoices(client, body.invoices));
    return json(200, { rows });
  }

  return json(404, { error: "API endpoint not found." });
}

export const handler = async (event) => {
  try {
    return await route(event);
  } catch (error) {
    console.error("Reimbursement API request failed:", error);
    const message = error instanceof Error ? error.message : "Unexpected API error.";
    const configFailure = /DATABASE_URL|APP_ACCESS_PASSWORD|SESSION_SECRET/.test(message);
    const databaseFailure = typeof error?.code === "string" &&
      (/^[0-9A-Z]{5}$/.test(error.code) || /^[A-Z][A-Z0-9_]+$/.test(error.code));
    const status = configFailure ? 503 : databaseFailure ? 500 : 400;
    return json(status, { error: message });
  }
};
