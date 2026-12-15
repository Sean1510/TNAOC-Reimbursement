import test from "node:test";
import assert from "node:assert/strict";
import {
  findCombinedMatches,
  findInProcess,
  normalizeAmount,
  parseInvoiceNumbers,
  validateDate,
} from "../netlify/functions/lib/domain.mjs";

test("invoice input splits delimiters and removes case-insensitive duplicates", () => {
  assert.deepEqual(parseInvoiceNumbers("INV-1; inv-1\nINV-2,\tINV-3"), [
    "INV-1",
    "INV-2",
    "INV-3",
  ]);
});

test("amount normalization compares equivalent decimal strings exactly", () => {
  assert.equal(normalizeAmount("$001,234.500"), "1234.5");
  assert.equal(normalizeAmount("-0.00"), "0");
  assert.equal(normalizeAmount("not an amount"), null);
});

test("mail date accepts supported formats and rejects impossible dates", () => {
  assert.equal(validateDate("2026-02-28", "mailed date", true), "2026-02-28");
  assert.equal(validateDate("2/28/2026"), "2026-02-28");
  assert.throws(() => validateDate("2026-02-30", "mailed date"), /valid mailed date/);
  assert.throws(() => validateDate("", "mailed date", true), /Enter mailed date/);
});

test("regular payment search and in-process actions preserve reimbursement stages", async () => {
  const client = {
    async query(sql) {
      if (sql.includes('FROM "TNAOC"."CBSInvoices"')) {
        return { rows: [{ invoice_no: "INV-1", vendor: "Vendor A", total: "100.00", status: "Approved" }] };
      }
      if (sql.includes('FROM "TNAOC"."InvoicePool"')) {
        return { rows: [{ invoice_no: "INV-1", vendor: "Vendor A", billing_amount: "100.00", reference_status: "Associated", document_no: "EP-1" }] };
      }
      if (sql.includes('FROM "TNAOC"."FinanceQueryEP"')) {
        return { rows: [{ document_no: "EP-1", amount: "100.00", payee: "Vendor A", paid_amount: null, status: "Approved", mailed_date: null, tracking: null, note: null, sr_status: "Posted", app: "YIWU XIANG" }] };
      }
      if (sql.includes('FROM "TNAOC"."Invoice Relation"') || sql.includes('FROM "TNAOC"."Special Payment"')) {
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL in test: ${sql}`);
    },
  };

  const results = await findCombinedMatches(client, ["inv-1"], null, "");
  assert.equal(results.length, 1);
  assert.equal(results[0][0], "Regular");
  assert.equal(results[0][2], "inv-1");
  assert.equal(results[0][9], "EP-1");
  assert.equal(results[0][11], "Approved");
  assert.equal(results[0][13], "QueryEP");

  const process = await findInProcess(client);
  assert.equal(process.length, 1);
  assert.equal(process[0][19], "Mail invoice to Vancouver");
});
