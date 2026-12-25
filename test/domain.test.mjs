import test from "node:test";
import assert from "node:assert/strict";
import {
  findCombinedMatches,
  findInProcess,
  findInvoicePoolCommentRecords,
  insertInvoiceRelations,
  insertSpecialPayments,
  normalizeAmount,
  parseInvoiceNumbers,
  upsertInvoicePool,
  upsertFinanceQueryEP,
  upsertCBSInvoices,
  updateInvoicePoolComments,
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

test("Invoice Relation adds new pairs, fills gaps, and rejects conflicting links", async () => {
  const relationClient = (existing = []) => {
    const writes = [];
    return {
      writes,
      async query(sql, values) {
        if (sql.includes("SELECT")) {
          return { rows: existing.filter((row) => row.actual_invoice === values[0] ||
            (values[1] && row.self_made_invoice === values[1])) };
        }
        if (/INSERT|UPDATE/.test(sql)) writes.push(values);
        return { rows: [] };
      },
    };
  };

  const empty = relationClient();
  assert.deepEqual(
    await insertInvoiceRelations(empty, [{ actualInvoice: "INV-9", actualPayee: "Vendor B" }]),
    { added: 1, updated: 0, skipped: 0 },
  );
  assert.deepEqual(empty.writes, [[null, "INV-9", "Vendor B"]]);

  const payeeOnly = relationClient([
    { id: 1, self_made_invoice: null, actual_invoice: "INV-9", actual_payee: "Vendor B" },
  ]);
  assert.deepEqual(
    await insertInvoiceRelations(payeeOnly, [{ selfMadeInvoice: "SM-9", actualInvoice: "INV-9" }]),
    { added: 0, updated: 1, skipped: 0 },
  );
  assert.deepEqual(payeeOnly.writes, [[1, "SM-9", "Vendor B"]]);

  const linked = relationClient([
    { id: 2, self_made_invoice: "SM-1", actual_invoice: "INV-1", actual_payee: null },
  ]);
  assert.deepEqual(
    await insertInvoiceRelations(linked, [{ selfMadeInvoice: "SM-1", actualInvoice: "INV-1" }]),
    { added: 0, updated: 0, skipped: 1 },
  );
  for (const record of [
    { selfMadeInvoice: "SM-1", actualInvoice: "INV-2" },
    { selfMadeInvoice: "SM-2", actualInvoice: "INV-1" },
  ]) {
    await assert.rejects(insertInvoiceRelations(linked, [record]), /already linked/);
  }
  assert.deepEqual(linked.writes, []);

  await assert.rejects(
    insertInvoiceRelations(linked, [{ actualInvoice: "INV-3" }]),
    /Self-Made Invoice# or an Actual Payee/,
  );
  await assert.rejects(
    insertInvoiceRelations(linked, [
      { selfMadeInvoice: "SM-3", actualInvoice: "INV-3" },
      { actualInvoice: " inv-3 ", actualPayee: "Vendor B" },
    ]),
    /more than once/,
  );
});

test("Special Payment inserts optional tax, employee, email, and package fields", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    },
  };

  await insertSpecialPayments(client, [{
    amount: "1,234.50",
    invoice: " INV-1 ",
    tax: "10.25",
    employeeCount: "4",
    approvalEmail: " approval@example.com ",
    invoiceEmail: " invoice@example.com ",
    package: " Package A ",
    mailedDate: "",
    tracking: "",
    note: "",
  }]);

  const insert = calls.find(({ sql }) => sql.includes('INSERT INTO "TNAOC"."Special Payment"'));
  assert.deepEqual(insert.values, [
    "1234.50", "INV-1", "10.25", 4, "approval@example.com",
    "invoice@example.com", "Package A", null, null, null,
  ]);
  assert.match(insert.sql, /"Tax", "Number of Employees", "Approval Email", "Invoice Email", "Package"/);

  calls.length = 0;
  await assert.rejects(
    insertSpecialPayments(client, [{ amount: "10", invoice: "INV-2", employeeCount: "1.5" }]),
    /whole number of employees/,
  );
  assert.equal(calls.at(-1).sql, "ROLLBACK");
});

test("CBS imports insert every invoice field and only update the seven mapped fields on UUID conflicts", async () => {
  const columns = [
    "Invoice No", "Vendor", "Invoice Type", "SapId", "Issue Date", "Due Date",
    "Tax Date", "Net Amt", "Tax Amt", "Total Amt", "Currency", "Local Net Amt",
    "Local Tax Amt", "Local Total Amt", "Disb invoice", "BL No", "Shipowner", "JO",
    "JO Amount", "Local Amount", "Activity date", "Status", "Workflow", "Rejected",
    "Data Source", "E-Invoice", "E-mail Send Status", "Sync Status", "PIC", "Remark",
    "Creator", "Create Date", "Update Date", "UUID", "procInstId",
  ];
  const record = Object.fromEntries(columns.map((column) => [column, null]));
  Object.assign(record, {
    "Invoice No": "INV-1",
    "Net Amt": "1,234.50",
    "Issue Date": "2026-02-28",
    Status: "Approved",
    Workflow: "Complete",
    Rejected: "N",
    "Update Date": "2026-12-15 12:34:56",
    "Sync Status": "Y",
    PIC: "finance",
    UUID: "uuid-1",
    procInstId: "12345",
  });
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    },
  };

  assert.equal(await upsertCBSInvoices(client, [record]), 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO "TNAOC"\."CBSInvoices"/);
  assert.match(calls[0].sql, /ON CONFLICT \("UUID"\) DO UPDATE SET/);
  assert.match(calls[0].sql, /"Status" = EXCLUDED\."Status"/);
  assert.match(calls[0].sql, /"PIC" = EXCLUDED\."PIC"$/);
  assert.doesNotMatch(calls[0].sql, /"Vendor" = EXCLUDED\."Vendor"/);
  assert.equal(calls[0].values[columns.indexOf("Net Amt")], "1234.50");
  assert.equal(calls[0].values[columns.indexOf("Issue Date")], "2026-02-28");
  assert.equal(calls[0].values[columns.indexOf("Update Date")], "2026-12-15 12:34:56");
});

test("CBS imports reject invalid values and duplicate UUIDs before writing", async () => {
  const columns = [
    "Invoice No", "Vendor", "Invoice Type", "SapId", "Issue Date", "Due Date",
    "Tax Date", "Net Amt", "Tax Amt", "Total Amt", "Currency", "Local Net Amt",
    "Local Tax Amt", "Local Total Amt", "Disb invoice", "BL No", "Shipowner", "JO",
    "JO Amount", "Local Amount", "Activity date", "Status", "Workflow", "Rejected",
    "Data Source", "E-Invoice", "E-mail Send Status", "Sync Status", "PIC", "Remark",
    "Creator", "Create Date", "Update Date", "UUID", "procInstId",
  ];
  const record = Object.fromEntries(columns.map((column) => [column, null]));
  record.UUID = "uuid-1";
  record["Issue Date"] = "2026-02-31";
  let queries = 0;
  const client = { async query() { queries += 1; return { rows: [] }; } };

  await assert.rejects(upsertCBSInvoices(client, [record]), /invalid "Issue Date" date/);
  record["Issue Date"] = null;
  await assert.rejects(upsertCBSInvoices(client, [record, record]), /Duplicate CBS UUID/);
  assert.equal(queries, 0);
});

test("FinanceQueryEP imports upsert by Doc No and preserve reimbursement-owned delivery columns", async () => {
  const columns = [
    "Voucher Number", "Doc No", "Exp Report Type", "Date", "Payment due date",
    "Currency", "Payment Method", "Amount", "Functional Amount", "App", "Payee",
    "Partner Type", "Status", "SR Status", "Full Electron", "Audit Date",
    "Reversed Flag", "Source Assign", "Paid Amt", "Payment Status", "Description",
    "Error Message", "Expense Journal Number", "Journal Date",
  ];
  const record = Object.fromEntries(columns.map((column) => [column, null]));
  Object.assign(record, {
    "Voucher Number": "V-1",
    "Doc No": "EP-1",
    "Exp Report Type": "Admin.Expense",
    Date: "2026-12-14",
    Amount: "6,023.00",
    "Functional Amount": "6023.00",
    App: "YIWU XIANG",
    Payee: "Vendor A",
    Status: "Approved",
    "Paid Amt": "0.00",
  });
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    },
  };

  assert.equal(await upsertFinanceQueryEP(client, [record]), 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO "TNAOC"\."FinanceQueryEP"/);
  assert.match(calls[0].sql, /ON CONFLICT \("Doc No"\) DO UPDATE SET/);
  assert.match(calls[0].sql, /"Status" = EXCLUDED\."Status"/);
  assert.doesNotMatch(calls[0].sql, /"Mailed Date"|"Tracking #"|"Note"/);
  assert.doesNotMatch(calls[0].sql, /"Doc No" = EXCLUDED\."Doc No"/);
  assert.equal(calls[0].values[columns.indexOf("Amount")], "6023.00");
  assert.equal(calls[0].values[columns.indexOf("Date")], "2026-12-14");
});

test("FinanceQueryEP imports reject missing Doc No, invalid dates, and duplicate Doc No before writing", async () => {
  const columns = [
    "Voucher Number", "Doc No", "Exp Report Type", "Date", "Payment due date",
    "Currency", "Payment Method", "Amount", "Functional Amount", "App", "Payee",
    "Partner Type", "Status", "SR Status", "Full Electron", "Audit Date",
    "Reversed Flag", "Source Assign", "Paid Amt", "Payment Status", "Description",
    "Error Message", "Expense Journal Number", "Journal Date",
  ];
  const record = Object.fromEntries(columns.map((column) => [column, null]));
  record["Doc No"] = "EP-1";
  record.Date = "2026-02-31";
  let queries = 0;
  const client = { async query() { queries += 1; return { rows: [] }; } };

  await assert.rejects(upsertFinanceQueryEP(client, [record]), /invalid "Date" date/);
  record.Date = null;
  await assert.rejects(upsertFinanceQueryEP(client, [record, record]), /Duplicate FinanceQueryEP Doc No/);
  record["Doc No"] = null;
  await assert.rejects(upsertFinanceQueryEP(client, [record]), /must have a valid Doc No/);
  assert.equal(queries, 0);
});

test("Invoice Pool imports upsert by Inv No# and Billing Date", async () => {
  const columns = [
    "Inv Code", "Inv No#", "Detail", "Invoice Image", "Invoice Category",
    "VIM Invoice Category", "Currency Code", "Vender", "Vhd Free Amt",
    "Billing Amount", "Reference Status", "Ref Reim No#", "Billing Date",
    "Deadline", "Vat Date", "Business Place", "TIN Code", "Vender1", "Inv# Operator",
  ];
  const record = Object.fromEntries(columns.map((column) => [column, null]));
  Object.assign(record, {
    "Inv Code": "2442368-0",
    "Inv No#": "2442368-0",
    Detail: "Detail",
    "Invoice Image": "Invoice Image",
    "Currency Code": "Canadian Dollar",
    Vender: "Office Central",
    "Vhd Free Amt": "109.95",
    "Billing Amount": "109.95",
    "Reference Status": "Associated",
    "Ref Reim No#": "EP261214CA080006",
    "Billing Date": "2026-12-11",
    "Vat Date": "2026-12-11",
    "Inv# Operator": "YIWU XIANG",
  });
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    },
  };

  assert.equal(await upsertInvoicePool(client, [record]), 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO "TNAOC"\."InvoicePool"/);
  assert.match(calls[0].sql, /ON CONFLICT \("Inv No#", "Billing Date"\) DO UPDATE SET/);
  assert.match(calls[0].sql, /"Billing Amount" = EXCLUDED\."Billing Amount"/);
  assert.doesNotMatch(calls[0].sql, /"Inv No#" = EXCLUDED\."Inv No#"/);
  assert.doesNotMatch(calls[0].sql, /"Billing Date" = EXCLUDED\."Billing Date"/);
  assert.equal(calls[0].values[columns.indexOf("Billing Amount")], "109.95");
  assert.equal(calls[0].values[columns.indexOf("Billing Date")], "2026-12-11");
});

test("Invoice Pool imports allow repeated invoice numbers with different billing dates", async () => {
  const columns = [
    "Inv Code", "Inv No#", "Detail", "Invoice Image", "Invoice Category",
    "VIM Invoice Category", "Currency Code", "Vender", "Vhd Free Amt",
    "Billing Amount", "Reference Status", "Ref Reim No#", "Billing Date",
    "Deadline", "Vat Date", "Business Place", "TIN Code", "Vender1", "Inv# Operator",
  ];
  const first = Object.fromEntries(columns.map((column) => [column, null]));
  Object.assign(first, { "Inv No#": "BMW-downpay", "Billing Date": "2026-01-15" });
  const second = { ...first, "Billing Date": "2026-02-15" };
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    },
  };

  assert.equal(await upsertInvoicePool(client, [first, second]), 2);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /ON CONFLICT \("Inv No#", "Billing Date"\)/);
});

test("Invoice Pool imports reject missing invoice keys, invalid dates, and duplicate composite keys before writing", async () => {
  const columns = [
    "Inv Code", "Inv No#", "Detail", "Invoice Image", "Invoice Category",
    "VIM Invoice Category", "Currency Code", "Vender", "Vhd Free Amt",
    "Billing Amount", "Reference Status", "Ref Reim No#", "Billing Date",
    "Deadline", "Vat Date", "Business Place", "TIN Code", "Vender1", "Inv# Operator",
  ];
  const record = Object.fromEntries(columns.map((column) => [column, null]));
  record["Inv No#"] = "INV-1";
  record["Billing Date"] = "2026-02-31";
  let queries = 0;
  const client = { async query() { queries += 1; return { rows: [] }; } };

  await assert.rejects(upsertInvoicePool(client, [record]), /invalid "Billing Date" date/);
  record["Billing Date"] = "2026-02-28";
  await assert.rejects(upsertInvoicePool(client, [record, record]), /Duplicate Invoice Pool key/);
  record["Billing Date"] = null;
  await assert.rejects(upsertInvoicePool(client, [record]), /must have a valid Billing Date/);
  record["Billing Date"] = "2026-02-28";
  record["Inv No#"] = null;
  await assert.rejects(upsertInvoicePool(client, [record]), /must have a valid Inv No#/);
  assert.equal(queries, 0);
});

test("Invoice Pool comment results include only null reimbursement references and resolve comments by invoice", async () => {
  let sql;
  const client = {
    async query(query) {
      sql = query;
      return {
        rows: [{
          invoice: "INV-1",
          invoice_code: "CODE-1",
          vendor: "Vendor A",
          amount: "100.00",
          currency: "USD",
          detail: "Office supplies",
          invoice_category: "Admin",
          billing_date: new Date("2026-12-11T00:00:00.000Z"),
          comments: "Follow up",
        }],
      };
    },
  };

  const records = await findInvoicePoolCommentRecords(client);
  assert.match(sql, /"Ref Reim No#" IS NULL/);
  assert.match(sql, /"TNAOC"\."Special Payment"/);
  assert.match(sql, /"TNAOC"\."InvoicePoolComments"/);
  assert.deepEqual(records[0], {
    invoice: "INV-1",
    invoice_code: "CODE-1",
    vendor: "Vendor A",
    amount: "100.00",
    currency: "USD",
    detail: "Office supplies",
    invoice_category: "Admin",
    billing_date: "2026-12-11",
    comments: "Follow up",
    key: "INV-1\u00002026-12-11",
  });
});

test("Invoice Pool comments update matching Special Payments or upsert/delete standalone comments", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.startsWith('UPDATE "TNAOC"."Special Payment"')) {
        return { rowCount: values[0] === "INV-SP" ? 1 : 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const count = await updateInvoicePoolComments(client, [
    { invoice: "INV-SP", comments: "Updated special note" },
    { invoice: "INV-NEW", comments: "New comment" },
    { invoice: "INV-NEW", comments: "New comment" },
    { invoice: "INV-CLEAR", comments: "" },
  ]);

  assert.equal(count, 3);
  assert.equal(calls[0].sql, "BEGIN");
  assert.deepEqual(calls.find(({ sql }) => sql.startsWith('UPDATE "TNAOC"."Special Payment"')).values, [
    "INV-SP", "Updated special note",
  ]);
  assert.match(calls.find(({ sql }) => sql.startsWith('INSERT INTO "TNAOC"."InvoicePoolComments"')).sql, /ON CONFLICT \("Inv No#"\) DO UPDATE/);
  assert.deepEqual(calls.find(({ sql }) => sql.startsWith('INSERT INTO "TNAOC"."InvoicePoolComments"')).values, [
    "INV-NEW", "New comment",
  ]);
  assert.deepEqual(calls.find(({ sql, values }) =>
    sql.startsWith('DELETE FROM "TNAOC"."InvoicePoolComments"') && values[0] === "INV-CLEAR",
  ).values, [
    "INV-CLEAR",
  ]);
  assert.ok(calls.some(({ sql, values }) =>
    sql.startsWith('DELETE FROM "TNAOC"."InvoicePoolComments"') && values[0] === "INV-SP",
  ));
  assert.equal(calls.at(-1).sql, "COMMIT");

  await assert.rejects(
    updateInvoicePoolComments(client, [{ invoice: "INV-1", comments: 42 }]),
    /Comments must be text/,
  );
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
      if (sql.includes('FROM "TNAOC"."Invoice Relation"')) {
        return { rows: [{ self_made_invoice: null, actual_invoice: "INV-1", actual_payee: "Jane Doe" }] };
      }
      if (sql.includes('FROM "TNAOC"."Special Payment"')) {
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL in test: ${sql}`);
    },
  };

  const results = await findCombinedMatches(client, ["inv-1"], null, "");
  assert.equal(results.length, 1);
  assert.equal(results[0][0], "Regular");
  assert.equal(results[0][2], "inv-1");
  assert.equal(results[0][6], "Jane Doe");
  assert.equal(results[0][10], "EP-1");
  assert.equal(results[0][12], "Approved");
  assert.equal(results[0][14], "QueryEP");
  assert.equal((await findCombinedMatches(client, [], null, "jane")).length, 1);

  const process = await findInProcess(client);
  assert.equal(process.length, 1);
  assert.equal(process[0][6], "Jane Doe");
  assert.equal(process[0][20], "Mail invoice to Vancouver");
});
