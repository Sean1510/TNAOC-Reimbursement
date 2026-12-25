import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import pg from "pg";
import {
  findCombinedMatches,
  findInProcess,
  findInvoicePoolCommentRecords,
  findMailRecords,
  insertInvoiceRelations,
  insertSpecialPayments,
  normalizeAmount,
  parseInvoiceNumbers,
  upsertFinanceQueryEP,
  upsertInvoicePool,
  upsertCBSInvoices,
  updateInvoicePoolComments,
  updateDeliveryNote,
  updateMailDetails,
} from "./lib/domain.mjs";

const { Pool } = pg;
const COOKIE_NAME = "tnaoc_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const CBS_IMPORT_TOKEN_TTL_SECONDS = 30 * 60;
const FINANCE_EP_IMPORT_MAX_ROWS = 50_000;
const CBS_IMPORT_ORIGINS = new Set([
  "https://cbsvim.lines.coscoshipping.com",
  "https://cbsfbsso.lines.coscoshipping.com",
]);
const FINANCE_EP_IMPORT_ORIGINS = new Set(["https://fcms.lines.coscoshipping.com"]);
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

function requestHeader(event, name) {
  const key = name.toLocaleLowerCase("en-US");
  return Object.entries(event.headers ?? {})
    .find(([header]) => header.toLocaleLowerCase("en-US") === key)?.[1];
}

function cbsImportCorsHeaders(event) {
  const origin = requestHeader(event, "origin");
  if (!CBS_IMPORT_ORIGINS.has(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "300",
    Vary: "Origin",
  };
}

function financeEPImportCorsHeaders(event) {
  const origin = requestHeader(event, "origin");
  if (!FINANCE_EP_IMPORT_ORIGINS.has(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "300",
    Vary: "Origin",
  };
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
  const cbsImportHeaders = path === "/api/cbs/import"
    ? cbsImportCorsHeaders(event)
    : null;
  const financeEPImportHeaders = path === "/api/finance-ep/import"
    ? financeEPImportCorsHeaders(event)
    : null;
  const invoicePoolImportHeaders = path === "/api/invoice-pool/import"
    ? financeEPImportCorsHeaders(event)
    : null;
  if (method === "OPTIONS" && [
    "/api/cbs/import", "/api/finance-ep/import", "/api/invoice-pool/import",
  ].includes(path)) {
    const headers = path === "/api/cbs/import"
      ? cbsImportHeaders
      : path === "/api/finance-ep/import"
        ? financeEPImportHeaders
        : invoicePoolImportHeaders;
    return headers
      ? json(200, { allowed: true }, headers)
      : json(403, { error: "Request origin was not accepted." });
  }
  const isCBSImport = path === "/api/cbs/import" && method === "POST";
  const isFinanceEPImport = path === "/api/finance-ep/import" && method === "POST";
  const isInvoicePoolImport = path === "/api/invoice-pool/import" && method === "POST";
  if (method !== "GET" && !checkOrigin(event) &&
    !(isCBSImport && cbsImportHeaders) && !(isFinanceEPImport && financeEPImportHeaders) &&
    !(isInvoicePoolImport && invoicePoolImportHeaders)) {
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

  if (isCBSImport) {
    const bearer = /^Bearer\s+([A-Za-z0-9_-]+)$/.exec(requestHeader(event, "authorization") ?? "");
    if (!bearer) return json(401, { error: "A valid CBS import token is required." }, cbsImportHeaders);
    if (!Array.isArray(body.records) || !body.records.length) {
      return json(400, { error: "No CBS invoice rows were provided." }, cbsImportHeaders);
    }

    const tokenHash = createHash("sha256").update(bearer[1]).digest("hex");
    const count = await withClient(async (client) => {
      await client.query("BEGIN");
      try {
        const token = await client.query(
          `UPDATE "TNAOC"."CBSImportTokens"
           SET consumed_at = NOW()
           WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
           RETURNING token_hash`,
          [tokenHash],
        );
        if (!token.rowCount) {
          await client.query("ROLLBACK");
          return null;
        }
        const imported = await upsertCBSInvoices(client, body.records);
        await client.query("COMMIT");
        return imported;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    });
    if (count === null) {
      return json(401, { error: "CBS import token is invalid, expired, or already used." }, cbsImportHeaders);
    }
    return json(200, { count }, cbsImportHeaders);
  }

  if (isFinanceEPImport) {
    const bearer = /^Bearer\s+([A-Za-z0-9_-]+)$/.exec(requestHeader(event, "authorization") ?? "");
    if (!bearer) {
      return json(401, { error: "A valid FinanceQueryEP import token is required." }, financeEPImportHeaders);
    }
    if (!Array.isArray(body.records) || !body.records.length) {
      return json(400, { error: "No FinanceQueryEP rows were provided." }, financeEPImportHeaders);
    }

    const tokenHash = createHash("sha256").update(bearer[1]).digest("hex");
    const count = await withClient(async (client) => {
      await client.query("BEGIN");
      try {
        const token = await client.query(
          `SELECT rows_imported
           FROM "TNAOC"."FinanceEPImportTokens"
           WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
           FOR UPDATE`,
          [tokenHash],
        );
        if (!token.rowCount) {
          await client.query("ROLLBACK");
          return null;
        }
        const totalRows = Number(token.rows[0].rows_imported) + body.records.length;
        if (totalRows > FINANCE_EP_IMPORT_MAX_ROWS) {
          throw new Error(
            `This FinanceQueryEP import token is limited to ${FINANCE_EP_IMPORT_MAX_ROWS.toLocaleString()} rows.`,
          );
        }
        const imported = await upsertFinanceQueryEP(client, body.records);
        await client.query(
          `UPDATE "TNAOC"."FinanceEPImportTokens"
           SET rows_imported = $2,
               consumed_at = CASE WHEN $3 THEN NOW() ELSE consumed_at END
           WHERE token_hash = $1`,
          [tokenHash, totalRows, body.finalBatch === true],
        );
        await client.query("COMMIT");
        return imported;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    });
    if (count === null) {
      return json(401, { error: "FinanceQueryEP import token is invalid, expired, or already used." }, financeEPImportHeaders);
    }
    return json(200, { count }, financeEPImportHeaders);
  }

  if (isInvoicePoolImport) {
    const bearer = /^Bearer\s+([A-Za-z0-9_-]+)$/.exec(requestHeader(event, "authorization") ?? "");
    if (!bearer) {
      return json(401, { error: "A valid Invoice Pool import token is required." }, invoicePoolImportHeaders);
    }
    if (!Array.isArray(body.records) || !body.records.length) {
      return json(400, { error: "No Invoice Pool rows were provided." }, invoicePoolImportHeaders);
    }

    const tokenHash = createHash("sha256").update(bearer[1]).digest("hex");
    const count = await withClient(async (client) => {
      await client.query("BEGIN");
      try {
        const token = await client.query(
          `UPDATE "TNAOC"."InvoicePoolImportTokens"
           SET consumed_at = NOW()
           WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
           RETURNING token_hash`,
          [tokenHash],
        );
        if (!token.rowCount) {
          await client.query("ROLLBACK");
          return null;
        }
        const imported = await upsertInvoicePool(client, body.records);
        await client.query("COMMIT");
        return imported;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    });
    if (count === null) {
      return json(401, { error: "Invoice Pool import token is invalid, expired, or already used." }, invoicePoolImportHeaders);
    }
    return json(200, { count }, invoicePoolImportHeaders);
  }

  if (!isAuthenticated(event)) {
    return json(401, { error: "Please sign in to use the reimbursement workspace." });
  }

  if (path === "/api/cbs/import-token" && method === "POST") {
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await withClient(async (client) => {
      await client.query(`DELETE FROM "TNAOC"."CBSImportTokens"`);
      await client.query(
        `INSERT INTO "TNAOC"."CBSImportTokens" (token_hash, expires_at)
         VALUES ($1, NOW() + INTERVAL '30 minutes')`,
        [tokenHash],
      );
    });
    return json(200, { token, expiresInSeconds: CBS_IMPORT_TOKEN_TTL_SECONDS });
  }

  if (path === "/api/finance-ep/import-token" && method === "POST") {
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await withClient(async (client) => {
      await client.query(`DELETE FROM "TNAOC"."FinanceEPImportTokens"`);
      await client.query(
        `INSERT INTO "TNAOC"."FinanceEPImportTokens" (token_hash, expires_at)
         VALUES ($1, NOW() + INTERVAL '30 minutes')`,
        [tokenHash],
      );
    });
    return json(200, { token, expiresInSeconds: CBS_IMPORT_TOKEN_TTL_SECONDS });
  }

  if (path === "/api/invoice-pool/import-token" && method === "POST") {
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await withClient(async (client) => {
      await client.query(`DELETE FROM "TNAOC"."InvoicePoolImportTokens"`);
      await client.query(
        `INSERT INTO "TNAOC"."InvoicePoolImportTokens" (token_hash, expires_at)
         VALUES ($1, NOW() + INTERVAL '30 minutes')`,
        [tokenHash],
      );
    });
    return json(200, { token, expiresInSeconds: CBS_IMPORT_TOKEN_TTL_SECONDS });
  }

  if (path === "/api/parties" && method === "GET") {
    const values = await withClient(async (client) => {
      const { rows } = await client.query(`
        SELECT DISTINCT party
        FROM (
          SELECT "Vendor" AS party FROM "TNAOC"."CBSInvoices"
          UNION ALL SELECT "Vender" FROM "TNAOC"."InvoicePool"
          UNION ALL SELECT "Payee" FROM "TNAOC"."FinanceQueryEP"
          UNION ALL SELECT "Actual Payee" FROM "TNAOC"."Invoice Relation"
        ) AS parties
        WHERE party IS NOT NULL AND BTRIM(party) <> ''
        ORDER BY party
      `);
      return rows.map((row) => row.party);
    });
    return json(200, { values });
  }

  if (path === "/api/invoice-pool/comments" && method === "GET") {
    const records = await withClient(findInvoicePoolCommentRecords);
    return json(200, {
      columns: [
        ["invoice", "Invoice number"],
        ["invoice_code", "Invoice code"],
        ["vendor", "Vendor"],
        ["amount", "Billing amount"],
        ["currency", "Currency"],
        ["detail", "Detail"],
        ["invoice_category", "Invoice category"],
        ["billing_date", "Billing date"],
        ["comments", "Comments"],
      ],
      records,
    });
  }

  if (path === "/api/invoice-pool/comments" && method === "PUT") {
    const count = await withClient((client) =>
      updateInvoicePoolComments(client, body.records),
    );
    return json(200, { count });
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
      "Vendor / Payee", "Actual Payee", "FinanceQueryEP App", "CBS Status",
      "InvoicePool Reference Status", "QueryEP Doc No", "Paid Amt", "QueryEP Status",
      "SR Status", "Current stage", "Combined", "Mailing status", "Tracking #",
      "Mailed Date", "Note", "Current status",
    ], rows, partyAppliesToRegularOnly: Boolean(party) });
  }

  if (path === "/api/process" && method === "GET") {
    const rows = await withClient(findInProcess);
    return json(200, { columns: [
      "Record type", "Record ID", "Invoice number", "Related invoice", "Amount",
      "Vendor / Payee", "Actual Payee", "CBS Status", "InvoicePool Reference Status",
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

  if (path === "/api/invoice-relations" && method === "POST") {
    const result = await withClient((client) => insertInvoiceRelations(client, body.records));
    return json(200, result);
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
    const failedPath = requestPath(event);
    const importHeaders = failedPath === "/api/cbs/import"
      ? cbsImportCorsHeaders(event)
      : failedPath === "/api/finance-ep/import"
        ? financeEPImportCorsHeaders(event)
        : failedPath === "/api/invoice-pool/import"
          ? financeEPImportCorsHeaders(event)
        : null;
    return json(status, { error: message }, importHeaders ?? {});
  }
};
