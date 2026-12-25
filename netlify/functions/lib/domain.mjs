export const FINANCE_EP_APP = "YIWU XIANG";

export const RESULT_COLUMNS = [
  "type",
  "recordId",
  "invoice",
  "relatedInvoice",
  "amount",
  "party",
  "app",
  "cbsStatus",
  "poolStatus",
  "epDocument",
  "paidAmount",
  "epStatus",
  "srStatus",
  "stage",
  "combined",
  "mailingStatus",
  "tracking",
  "mailedDate",
  "note",
  "status",
];

const CBS_INVOICE_COLUMNS = [
  "Invoice No", "Vendor", "Invoice Type", "SapId", "Issue Date", "Due Date",
  "Tax Date", "Net Amt", "Tax Amt", "Total Amt", "Currency", "Local Net Amt",
  "Local Tax Amt", "Local Total Amt", "Disb invoice", "BL No", "Shipowner", "JO",
  "JO Amount", "Local Amount", "Activity date", "Status", "Workflow", "Rejected",
  "Data Source", "E-Invoice", "E-mail Send Status", "Sync Status", "PIC", "Remark",
  "Creator", "Create Date", "Update Date", "UUID", "procInstId",
];
const CBS_INVOICE_NUMERIC_COLUMNS = new Set([
  "Net Amt", "Tax Amt", "Total Amt", "Local Net Amt", "Local Tax Amt",
  "Local Total Amt", "JO Amount", "Local Amount",
]);
const CBS_INVOICE_DATE_COLUMNS = new Set([
  "Issue Date", "Due Date", "Tax Date", "Activity date",
]);
const CBS_INVOICE_TIMESTAMP_COLUMNS = new Set(["Create Date", "Update Date"]);
const CBS_INVOICE_UPDATE_COLUMNS = [
  "Status", "Workflow", "Rejected", "Update Date", "procInstId", "Sync Status", "PIC",
];
const FINANCE_EP_COLUMNS = [
  "Voucher Number", "Doc No", "Exp Report Type", "Date", "Payment due date",
  "Currency", "Payment Method", "Amount", "Functional Amount", "App", "Payee",
  "Partner Type", "Status", "SR Status", "Full Electron", "Audit Date",
  "Reversed Flag", "Source Assign", "Paid Amt", "Payment Status", "Description",
  "Error Message", "Expense Journal Number", "Journal Date",
];
const FINANCE_EP_NUMERIC_COLUMNS = new Set(["Amount", "Functional Amount", "Paid Amt"]);
const FINANCE_EP_DATE_COLUMNS = new Set(["Date", "Payment due date", "Audit Date", "Journal Date"]);
const INVOICE_POOL_COLUMNS = [
  "Inv Code", "Inv No#", "Detail", "Invoice Image", "Invoice Category",
  "VIM Invoice Category", "Currency Code", "Vender", "Vhd Free Amt",
  "Billing Amount", "Reference Status", "Ref Reim No#", "Billing Date",
  "Deadline", "Vat Date", "Business Place", "TIN Code", "Vender1", "Inv# Operator",
];
const INVOICE_POOL_NUMERIC_COLUMNS = new Set(["Vhd Free Amt", "Billing Amount"]);
const INVOICE_POOL_DATE_COLUMNS = new Set(["Billing Date", "Deadline", "Vat Date"]);

export function display(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

export function normalize(value) {
  return display(value).trim().toLocaleLowerCase("en-US");
}

export function parseInvoiceNumbers(value) {
  const seen = new Set();
  return String(value ?? "")
    .split(/[,;\t\r\n]+/)
    .map((item) => item.trim())
    .filter((item) => {
      const key = normalize(item);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function normalizeAmount(value) {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).replace(/[,$\s]/g, "");
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const sign = match[1] === "-" ? "-" : "";
  const integer = match[2].replace(/^0+(?=\d)/, "");
  const fraction = (match[3] ?? "").replace(/0+$/, "");
  if (integer === "0" && !fraction) return "0";
  return `${sign}${integer}${fraction ? `.${fraction}` : ""}`;
}

export function validateDate(value, label = "Date", required = false) {
  const text = String(value ?? "").trim();
  if (!text) {
    if (required) throw new Error(`Enter ${label.toLocaleLowerCase()}.`);
    return null;
  }
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!isoMatch && !usMatch) {
    throw new Error(`Enter ${label.toLocaleLowerCase()} as YYYY-MM-DD or MM/DD/YYYY.`);
  }
  const year = Number((isoMatch ?? usMatch)[isoMatch ? 1 : 3]);
  const month = Number((isoMatch ?? usMatch)[isoMatch ? 2 : 1]);
  const day = Number((isoMatch ?? usMatch)[isoMatch ? 3 : 2]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Enter a valid ${label.toLocaleLowerCase()}.`);
  }
  return date.toISOString().slice(0, 10);
}

export async function fetchRegularData(client) {
  const [cbsResult, poolResult, epResult, relationResult] = await Promise.all([
    client.query(
      'SELECT "Invoice No" AS invoice_no, "Vendor" AS vendor, "Total Amt" AS total, "Status" AS status FROM "TNAOC"."CBSInvoices"',
    ),
    client.query(
      'SELECT "Inv No#" AS invoice_no, "Vender" AS vendor, "Billing Amount" AS billing_amount, "Reference Status" AS reference_status, "Ref Reim No#" AS document_no FROM "TNAOC"."InvoicePool"',
    ),
    client.query(
      'SELECT "Doc No" AS document_no, "Amount" AS amount, "Payee" AS payee, "Paid Amt" AS paid_amount, "Status" AS status, "Mailed Date" AS mailed_date, "Tracking #" AS tracking, "Note" AS note, "SR Status" AS sr_status, "App" AS app FROM "TNAOC"."FinanceQueryEP"',
    ),
    client.query(
      'SELECT "Self-Made Invoice#" AS self_made_invoice, "Actual Invoice#" AS actual_invoice, "Actual Payee" AS actual_payee FROM "TNAOC"."Invoice Relation"',
    ),
  ]);

  const canceled = new Set();
  const active = new Set();
  for (const row of cbsResult.rows) {
    const key = normalize(row.invoice_no);
    if (!key) continue;
    if (["canceled", "cancelled"].includes(normalize(row.status))) canceled.add(key);
    else active.add(key);
  }
  for (const key of active) canceled.delete(key);

  const cbsByInvoice = new Map();
  for (const row of cbsResult.rows) {
    const key = normalize(row.invoice_no);
    if (!key || ["canceled", "cancelled"].includes(normalize(row.status))) continue;
    if (!cbsByInvoice.has(key)) cbsByInvoice.set(key, []);
    cbsByInvoice.get(key).push(row);
  }

  const poolByInvoice = new Map();
  for (const row of poolResult.rows) {
    const key = normalize(row.invoice_no);
    if (!key || canceled.has(key)) continue;
    if (!poolByInvoice.has(key)) poolByInvoice.set(key, []);
    poolByInvoice.get(key).push(row);
  }

  const epByDocument = new Map();
  for (const row of epResult.rows) {
    const key = normalize(row.document_no);
    if (!key) continue;
    if (!epByDocument.has(key)) epByDocument.set(key, []);
    epByDocument.get(key).push(row);
  }

  const poolInvoicesByDocument = new Map();
  for (const [invoiceKey, rows] of poolByInvoice) {
    for (const row of rows) {
      const documentKey = normalize(row.document_no);
      if (!epByDocument.has(documentKey)) continue;
      if (!poolInvoicesByDocument.has(documentKey)) {
        poolInvoicesByDocument.set(documentKey, new Set());
      }
      poolInvoicesByDocument.get(documentKey).add(invoiceKey);
    }
  }
  const combinedDocuments = new Set(
    [...poolInvoicesByDocument]
      .filter(([, invoices]) => invoices.size >= 2)
      .map(([document]) => document),
  );

  const relatedInvoices = new Map();
  const relatedInvoiceLabels = new Map();
  const actualPayees = new Map();
  for (const row of relationResult.rows) {
    const key = normalize(row.self_made_invoice);
    const actualKey = normalize(row.actual_invoice);
    const actual = display(row.actual_invoice);
    if (!actualKey) continue;
    const payee = display(row.actual_payee).trim();
    if (payee) {
      for (const invoiceKey of [key, actualKey].filter(Boolean)) {
        if (!actualPayees.has(invoiceKey)) actualPayees.set(invoiceKey, []);
        actualPayees.get(invoiceKey).push(payee);
      }
    }
    if (!key) continue;
    if (!relatedInvoices.has(key)) relatedInvoices.set(key, []);
    if (!relatedInvoices.get(key).some((item) => normalize(item) === actualKey)) {
      relatedInvoices.get(key).push(actual);
    }
    if (!relatedInvoiceLabels.has(key)) {
      relatedInvoiceLabels.set(key, display(row.self_made_invoice));
    }
  }

  return {
    cbsByInvoice,
    poolByInvoice,
    epByDocument,
    combinedDocuments,
    relatedInvoices,
    relatedInvoiceLabels,
    actualPayees,
  };
}

function regularRowsForInvoice(invoiceNo, data) {
  const invoiceKey = normalize(invoiceNo);
  const cbsRows = [...(data.cbsByInvoice.get(invoiceKey) ?? [])];
  let poolRows = [...(data.poolByInvoice.get(invoiceKey) ?? [])];
  if (!poolRows.length) {
    for (const actualInvoice of data.relatedInvoices.get(invoiceKey) ?? []) {
      poolRows.push(...(data.poolByInvoice.get(normalize(actualInvoice)) ?? []));
    }
  }
  if (!cbsRows.length) {
    for (const row of poolRows) {
      cbsRows.push(...(data.cbsByInvoice.get(normalize(row.invoice_no)) ?? []));
    }
  }
  const cbsRecords = cbsRows.length ? cbsRows : [null];

  if (!poolRows.length) {
    if (cbsRows.length) {
      return cbsRows.map((row) => [
        "Regular", "", display(invoiceNo), "", display(row.total),
        display(row.vendor), display(row.status), "", "", "", "", "CBSInvoices",
        "", "Not in QueryEP", "", "", "", display(row.status), "", "", true,
      ]);
    }
    return [[
      "Regular", "", display(invoiceNo), "", "", "", "", "", "", "", "",
      "Not found", "", "Not in QueryEP", "", "", "",
      "No matching regular reimbursement record", "", "", false,
    ]];
  }

  const results = [];
  for (const pool of poolRows) {
    const epRows = data.epByDocument.get(normalize(pool.document_no)) ?? [null];
    for (const cbs of cbsRecords) {
      for (const ep of epRows) {
        const hasEp = Boolean(ep);
        const combined = hasEp && data.combinedDocuments.has(normalize(ep.document_no))
          ? "Yes"
          : "";
        const currentStatus = hasEp
          ? ep.paid_amount !== null ? "Paid" : "Unpaid"
          : display(pool.reference_status);
        const tracking = hasEp ? display(ep.tracking).trim() : "";
        const partyValues = [cbs?.vendor, pool.vendor, ep?.payee]
          .map(display)
          .filter(Boolean);
        const amount = cbs?.total ?? pool.billing_amount ?? ep?.amount;
        results.push([
          "Regular", "", display(invoiceNo),
          normalize(pool.invoice_no) !== invoiceKey ? display(pool.invoice_no) : "",
          display(amount), [...new Set(partyValues)].join(" / "),
          display(cbs?.status), display(pool.reference_status),
          display(ep?.document_no), display(ep?.paid_amount), display(ep?.status),
          hasEp ? "QueryEP" : "InvoicePool", combined,
          hasEp ? tracking ? "Mailed" : "Not mailed" : "Not in QueryEP",
          tracking, display(ep?.mailed_date), display(ep?.note), currentStatus,
          display(ep?.sr_status), display(ep?.app), true,
        ]);
      }
    }
  }
  return results;
}

function actualPayeesFor(data, invoiceNo) {
  const key = normalize(invoiceNo);
  const keys = [key, ...(data.relatedInvoices.get(key) ?? []).map(normalize)];
  const names = new Map();
  for (const item of keys) {
    for (const payee of data.actualPayees.get(item) ?? []) names.set(normalize(payee), payee);
  }
  return [...names.values()];
}

function hasActualPayee(data, invoiceNo, partyKey) {
  return actualPayeesFor(data, invoiceNo).some((payee) => normalize(payee).includes(partyKey));
}

function hasAmount(data, invoiceNo, relatedInvoice, wantedAmount) {
  const keys = [normalize(invoiceNo), normalize(relatedInvoice)].filter(Boolean);
  const amounts = [];
  for (const key of keys) {
    for (const cbs of data.cbsByInvoice.get(key) ?? []) amounts.push(cbs.total);
    for (const pool of data.poolByInvoice.get(key) ?? []) {
      amounts.push(pool.billing_amount);
      for (const ep of data.epByDocument.get(normalize(pool.document_no)) ?? []) {
        amounts.push(ep.amount);
      }
    }
  }
  return amounts.some((value) => normalizeAmount(value) === wantedAmount);
}

export function formatResultRow(row, includeApp = true, actualPayee = "") {
  return [
    ...row.slice(0, 6),
    actualPayee,
    ...(includeApp ? [row[19]] : []),
    ...row.slice(6, 11),
    row[18],
    ...row.slice(11, 18),
    ...row.slice(20, 21),
  ];
}

export async function findRegularMatches(data, invoices, amountFilter, partyFilter) {
  const candidates = invoices.length
    ? invoices
    : (() => {
        const values = new Map();
        for (const rows of data.cbsByInvoice.values()) {
          for (const row of rows) values.set(normalize(row.invoice_no), row.invoice_no);
        }
        for (const rows of data.poolByInvoice.values()) {
          if (rows[0]) values.set(normalize(rows[0].invoice_no), rows[0].invoice_no);
        }
        for (const [selfMade, actuals] of data.relatedInvoices) {
          if (actuals.some((actual) => data.poolByInvoice.has(normalize(actual)))) {
            values.set(selfMade, data.relatedInvoiceLabels.get(selfMade) ?? selfMade);
          }
        }
        return [...values.values()];
      })();
  const partyKey = normalize(partyFilter);
  const rows = [];
  for (const invoice of candidates) {
    for (const row of regularRowsForInvoice(invoice, data)) {
      if (!row[20]) {
        if (invoices.length && amountFilter === null && !partyKey) rows.push(row.slice(0, 20));
        continue;
      }
      if (amountFilter !== null && !hasAmount(data, row[2], row[3], amountFilter)) continue;
      if (partyKey && !normalize(row[5]).includes(partyKey) &&
        !hasActualPayee(data, row[2], partyKey)) continue;
      rows.push(row.slice(0, 20));
    }
  }
  return rows;
}

export async function findSpecialMatches(client, invoices, amountFilter) {
  const { rows } = await client.query(
    'SELECT "ID" AS id, "Amount" AS amount, "Invoice#" AS invoice, "Mailed Date" AS mailed_date, "Tracking #" AS tracking, "Note" AS note FROM "TNAOC"."Special Payment"',
  );
  const invoiceKeys = new Set(invoices.map(normalize));
  return rows
    .filter((row) => !invoiceKeys.size || invoiceKeys.has(normalize(row.invoice)))
    .filter((row) => amountFilter === null || normalizeAmount(row.amount) === amountFilter)
    .map((row) => {
      const tracking = display(row.tracking).trim();
      const mailed = tracking ? "Mailed" : "Not mailed";
      return [
        "Special Payment", display(row.id), display(row.invoice), "",
        display(row.amount), "", "", "", "", "", "", "Special Payment", "",
        mailed, tracking, display(row.mailed_date), display(row.note), mailed, "", "",
      ];
    });
}

export async function findCombinedMatches(client, invoices, amountFilter, partyFilter) {
  const data = await fetchRegularData(client);
  const regular = await findRegularMatches(data, invoices, amountFilter, partyFilter);
  const partyKey = normalize(partyFilter);
  const narrowed = invoices.length > 0 || amountFilter !== null;
  let special = narrowed || partyKey
    ? await findSpecialMatches(client, invoices, amountFilter)
    : [];
  // A payee-only search returns special payments linked through Actual Payee.
  if (!narrowed) special = special.filter((row) => hasActualPayee(data, row[2], partyKey));
  const rows = regular.filter((row) => !(row[0] === "Regular" && row[11] === "Not found"));
  rows.push(...special);
  if (invoices.length && amountFilter === null && !partyFilter) {
    const found = new Set(rows.map((row) => normalize(row[2])));
    for (const invoice of invoices) {
      if (!found.has(normalize(invoice))) {
        rows.push([
          "Not found", "", invoice, "", "", "", "", "", "", "", "",
          "Not found", "", "Not in QueryEP", "", "", "",
          "No matching record in either category", "", "",
        ]);
      }
    }
  }
  rows.sort((a, b) => normalize(a[2]).localeCompare(normalize(b[2])) || normalize(a[0]).localeCompare(normalize(b[0])));
  return rows.map((row) => formatResultRow(row, true, actualPayeesFor(data, row[2]).join(" / ")));
}

export async function findInProcess(client) {
  const data = await fetchRegularData(client);
  const invoices = new Map();
  for (const rows of data.cbsByInvoice.values()) {
    for (const row of rows) invoices.set(normalize(row.invoice_no), row.invoice_no);
  }
  const process = [];
  for (const invoice of invoices.values()) {
    for (const raw of regularRowsForInvoice(invoice, data)) {
      if (!raw[20]) continue;
      const row = raw.slice(0, 20);
      let nextStep;
      let priority;
      if (row[8]) {
        if (row[9].trim()) continue;
        if (normalize(row[10]) !== "approved") {
          nextStep = "Wait for QueryEP Status = Approved";
          priority = 3;
        } else if (row[13] !== "Mailed") {
          nextStep = "Mail invoice to Vancouver";
          priority = 2;
        } else if (normalize(row[18]) === "posted") {
          nextStep = "Ready for payment";
          priority = 0;
        } else {
          nextStep = "Wait for SR Status = Posted";
          priority = 1;
        }
      } else if (row[11] === "InvoicePool") {
        nextStep = "Waiting for QueryEP";
        priority = 4;
      } else {
        nextStep = "Waiting for InvoicePool";
        priority = 5;
      }
      process.push({ row: formatResultRow(row, false, actualPayeesFor(data, row[2]).join(" / ")), nextStep, priority });
    }
  }
  for (const row of await findSpecialMatches(client, [], null)) {
    if (!String(row[14]).trim()) {
      process.push({ row: formatResultRow(row, false, actualPayeesFor(data, row[2]).join(" / ")), nextStep: "Mail invoice to Vancouver", priority: 2 });
    }
  }
  process.sort((a, b) => a.priority - b.priority || normalize(a.row[2]).localeCompare(normalize(b.row[2])) || normalize(a.row[0]).localeCompare(normalize(b.row[0])));
  return process.map(({ row, nextStep }) => [...row, nextStep]);
}

export async function findMailRecords(client, unmailedOnly = false) {
  const data = await fetchRegularData(client);
  const { rows: currentDocs } = await client.query(
    'SELECT "Doc No" AS document_no FROM "TNAOC"."FinanceQueryEP" WHERE "App" = $1',
    [FINANCE_EP_APP],
  );
  const allowedDocs = new Set(currentDocs.map((row) => normalize(row.document_no)));
  const invoicesByDocument = new Map();
  for (const poolRows of data.poolByInvoice.values()) {
    for (const row of poolRows) {
      const key = normalize(row.document_no);
      if (!key) continue;
      if (!invoicesByDocument.has(key)) invoicesByDocument.set(key, []);
      if (!invoicesByDocument.get(key).some((invoice) => normalize(invoice) === normalize(row.invoice_no))) {
        invoicesByDocument.get(key).push(display(row.invoice_no));
      }
    }
  }
  const records = [];
  for (const rows of data.epByDocument.values()) {
    for (const ep of rows) {
      if (!allowedDocs.has(normalize(ep.document_no))) continue;
      const tracking = display(ep.tracking).trim();
      if (unmailedOnly && (tracking || ep.note !== null)) continue;
      records.push({
        type: "Regular",
        invoice: (invoicesByDocument.get(normalize(ep.document_no)) ?? []).join(", "),
        key: display(ep.document_no),
        amount: display(ep.amount),
        party: display(ep.payee),
        actualPayee: [...new Set((invoicesByDocument.get(normalize(ep.document_no)) ?? [])
          .flatMap((invoice) => actualPayeesFor(data, invoice)))].join(" / "),
        status: display(ep.status),
        srStatus: display(ep.sr_status),
        mailedDate: display(ep.mailed_date),
        tracking,
        note: display(ep.note),
        mailStatus: tracking ? "Mailed" : "Not mailed",
        table: "FinanceQueryEP",
      });
    }
  }
  const { rows: specialRows } = await client.query(
    'SELECT "ID" AS id, "Amount" AS amount, "Invoice#" AS invoice, "Mailed Date" AS mailed_date, "Tracking #" AS tracking, "Note" AS note FROM "TNAOC"."Special Payment"',
  );
  for (const special of specialRows) {
    const tracking = display(special.tracking).trim();
    if (unmailedOnly && tracking) continue;
    records.push({
      type: "Special Payment",
      invoice: display(special.invoice),
      key: display(special.id),
      amount: display(special.amount),
      party: "",
      actualPayee: actualPayeesFor(data, special.invoice).join(" / "),
      status: "",
      srStatus: "",
      mailedDate: display(special.mailed_date),
      tracking,
      note: display(special.note),
      mailStatus: tracking ? "Mailed" : "Not mailed",
      table: "Special Payment",
    });
  }
  records.sort((a, b) => normalize(a.invoice).localeCompare(normalize(b.invoice)) || normalize(a.type).localeCompare(normalize(b.type)));
  return records;
}

export async function findInvoicePoolCommentRecords(client) {
  const { rows } = await client.query(`
    SELECT
      pool."Inv No#" AS invoice,
      pool."Inv Code" AS invoice_code,
      pool."Vender" AS vendor,
      pool."Billing Amount" AS amount,
      pool."Currency Code" AS currency,
      pool."Detail" AS detail,
      pool."Invoice Category" AS invoice_category,
      pool."Billing Date" AS billing_date,
      COALESCE(NULLIF(BTRIM(special."Note"), ''), comments."Comments", '') AS comments
    FROM "TNAOC"."InvoicePool" AS pool
    LEFT JOIN LATERAL (
      SELECT payment."ID", payment."Note"
      FROM "TNAOC"."Special Payment" AS payment
      WHERE payment."Invoice#" = pool."Inv No#"
      ORDER BY payment."ID" DESC
      LIMIT 1
    ) AS special ON TRUE
    LEFT JOIN "TNAOC"."InvoicePoolComments" AS comments
      ON comments."Inv No#" = pool."Inv No#"
    WHERE pool."Ref Reim No#" IS NULL
    ORDER BY pool."Inv No#", pool."Billing Date"
  `);
  return rows.map((row) => ({
    ...row,
    invoice: display(row.invoice),
    amount: display(row.amount),
    billing_date: display(row.billing_date),
    comments: display(row.comments),
    key: `${display(row.invoice)}\u0000${display(row.billing_date)}`,
  }));
}

export async function updateInvoicePoolComments(client, records) {
  if (!Array.isArray(records) || !records.length) {
    throw new Error("Select at least one Invoice Pool record.");
  }
  if (records.length > 200) throw new Error("Update no more than 200 Invoice Pool records at a time.");

  const uniqueRecords = new Map();
  for (const record of records) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("Invalid Invoice Pool comment record.");
    }
    const invoice = String(record.invoice ?? "").trim();
    if (!invoice || invoice.length > 500) {
      throw new Error("Each Invoice Pool comment record must have a valid invoice number.");
    }
    if (typeof record.comments !== "string") {
      throw new Error("Comments must be text.");
    }
    uniqueRecords.set(invoice, record.comments);
  }

  await client.query("BEGIN");
  try {
    for (const [invoice, comments] of uniqueRecords) {
      const special = await client.query(
        'UPDATE "TNAOC"."Special Payment" SET "Note" = NULLIF($2, \'\') WHERE "Invoice#" = $1 RETURNING "ID"',
        [invoice, comments.trim() ? comments : ""],
      );
      if (special.rowCount) {
        await client.query(
          'DELETE FROM "TNAOC"."InvoicePoolComments" WHERE "Inv No#" = $1',
          [invoice],
        );
        continue;
      }

      if (comments.trim()) {
        await client.query(
          `INSERT INTO "TNAOC"."InvoicePoolComments" ("Inv No#", "Comments")
           VALUES ($1, $2)
           ON CONFLICT ("Inv No#") DO UPDATE SET "Comments" = EXCLUDED."Comments"`,
          [invoice, comments],
        );
      } else {
        await client.query(
          'DELETE FROM "TNAOC"."InvoicePoolComments" WHERE "Inv No#" = $1',
          [invoice],
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return uniqueRecords.size;
}

export async function updateMailDetails(client, targets, mailedDate, tracking) {
  if (!Array.isArray(targets) || !targets.length) throw new Error("Select at least one record.");
  if (targets.length > 200) throw new Error("Update no more than 200 records at a time.");
  const parsedDate = validateDate(mailedDate, "mailed date", true);
  const trackingValue = String(tracking ?? "").trim();
  if (!trackingValue) throw new Error("Enter a tracking number before marking records as mailed.");
  await client.query("BEGIN");
  try {
    for (const target of targets) {
      if (!target || !["FinanceQueryEP", "Special Payment"].includes(target.table)) {
        throw new Error("Invalid mailing target.");
      }
      const table = target.table === "FinanceQueryEP" ? '"TNAOC"."FinanceQueryEP"' : '"TNAOC"."Special Payment"';
      const keyColumn = target.table === "FinanceQueryEP" ? '"Doc No"' : '"ID"';
      const { rows } = await client.query(
        `UPDATE ${table} SET "Mailed Date" = $1, "Tracking #" = $2 WHERE ${keyColumn} = $3 AND COALESCE(BTRIM("Tracking #"), '') = '' RETURNING ${keyColumn} AS record_key`,
        [parsedDate, trackingValue, target.key],
      );
      if (!rows.length) {
        throw new Error(`${target.table} record ${target.key} was not found or is already mailed; refresh and try again.`);
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return targets.length;
}

export async function updateDeliveryNote(client, target, note) {
  if (!target || !["FinanceQueryEP", "Special Payment"].includes(target.table)) {
    throw new Error("Invalid delivery-note target.");
  }
  const table = target.table === "FinanceQueryEP" ? '"TNAOC"."FinanceQueryEP"' : '"TNAOC"."Special Payment"';
  const keyColumn = target.table === "FinanceQueryEP" ? '"Doc No"' : '"ID"';
  const { rows } = await client.query(
    `UPDATE ${table} SET "Note" = $1 WHERE ${keyColumn} = $2 RETURNING ${keyColumn} AS record_key`,
    [String(note ?? ""), target.key],
  );
  if (!rows.length) throw new Error(`${target.table} record ${target.key} was not found; refresh and try again.`);
}

export async function insertSpecialPayments(client, records) {
  if (!Array.isArray(records) || !records.length) throw new Error("Add at least one record before saving.");
  if (records.length > 200) throw new Error("Save no more than 200 records at a time.");
  await client.query("BEGIN");
  try {
    for (const record of records) {
      const amount = normalizeAmount(record?.amount);
      const invoice = String(record?.invoice ?? "").trim();
      if (amount === null) throw new Error("Enter a valid amount for each special payment.");
      if (!invoice) throw new Error("Enter an invoice number for each special payment.");
      const taxInput = String(record?.tax ?? "").trim();
      const tax = taxInput ? normalizeAmount(taxInput) : null;
      if (taxInput && tax === null) throw new Error("Enter a valid tax amount for each special payment.");
      const employeeInput = String(record?.employeeCount ?? "").trim();
      const employeeCount = employeeInput ? Number(employeeInput) : null;
      if (employeeInput && (!Number.isSafeInteger(employeeCount) || employeeCount < 0)) {
        throw new Error("Enter a whole number of employees (zero or greater) for each special payment.");
      }
      const mailedDate = validateDate(record.mailedDate, "mailed date");
      await client.query(
        'INSERT INTO "TNAOC"."Special Payment" ("Amount", "Invoice#", "Tax", "Number of Employees", "Approval Email", "Invoice Email", "Package", "Mailed Date", "Tracking #", "Note") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [
          amount,
          invoice,
          tax,
          employeeCount,
          String(record.approvalEmail ?? "").trim() || null,
          String(record.invoiceEmail ?? "").trim() || null,
          String(record.package ?? "").trim() || null,
          mailedDate,
          String(record.tracking ?? "").trim() || null,
          String(record.note ?? "").trim() || null,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return records.length;
}

export async function insertInvoiceRelations(client, records) {
  if (!Array.isArray(records) || !records.length) {
    throw new Error("Add at least one invoice relationship before saving.");
  }
  if (records.length > 200) {
    throw new Error("Save no more than 200 invoice relationships at a time.");
  }

  const normalized = records.map((record, index) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error(`Invoice relationship ${index + 1} must be an object.`);
    }
    const selfMadeInvoice = String(record.selfMadeInvoice ?? "").trim();
    const actualInvoice = String(record.actualInvoice ?? "").trim();
    if (selfMadeInvoice.length > 500) {
      throw new Error(`Invoice relationship ${index + 1} must have a valid Self-Made Invoice#.`);
    }
    if (!actualInvoice || actualInvoice.length > 500) {
      throw new Error(`Invoice relationship ${index + 1} must have a valid Actual Invoice#.`);
    }
    const actualPayee = String(record.actualPayee ?? "").trim();
    if (actualPayee.length > 500) {
      throw new Error(`Invoice relationship ${index + 1} has an Actual Payee that is too long.`);
    }
    if (!selfMadeInvoice && !actualPayee) {
      throw new Error(`Invoice relationship ${index + 1} needs a Self-Made Invoice# or an Actual Payee.`);
    }
    return { selfMadeInvoice, actualInvoice, actualPayee };
  });

  const actualKeys = new Set();
  const selfMadeKeys = new Set();
  for (const record of normalized) {
    const actualKey = normalize(record.actualInvoice);
    const selfMadeKey = normalize(record.selfMadeInvoice);
    if (actualKeys.has(actualKey)) {
      throw new Error(`Actual Invoice# "${record.actualInvoice}" appears more than once in this batch.`);
    }
    if (selfMadeKey && selfMadeKeys.has(selfMadeKey)) {
      throw new Error(`Self-Made Invoice# "${record.selfMadeInvoice}" appears more than once in this batch.`);
    }
    actualKeys.add(actualKey);
    if (selfMadeKey) selfMadeKeys.add(selfMadeKey);
  }

  let added = 0;
  let skipped = 0;
  let updated = 0;
  await client.query("BEGIN");
  try {
    for (const { selfMadeInvoice, actualInvoice, actualPayee } of normalized) {
      const { rows } = await client.query(
        `SELECT "ID" AS id, "Self-Made Invoice#" AS self_made_invoice,
                "Actual Invoice#" AS actual_invoice, "Actual Payee" AS actual_payee
         FROM "TNAOC"."Invoice Relation"
         WHERE LOWER(BTRIM("Actual Invoice#")) = LOWER($1::text)
            OR ($2::text <> '' AND LOWER(BTRIM("Self-Made Invoice#")) = LOWER($2::text))`,
        [actualInvoice, selfMadeInvoice],
      );
      const existing = rows.find((row) => normalize(row.actual_invoice) === normalize(actualInvoice));
      const other = rows.find((row) => row !== existing);
      if (other) {
        throw new Error(`Self-Made Invoice# "${selfMadeInvoice}" is already linked to Actual Invoice# "${other.actual_invoice}".`);
      }
      if (!existing) {
        await client.query(
          `INSERT INTO "TNAOC"."Invoice Relation" ("Self-Made Invoice#", "Actual Invoice#", "Actual Payee")
           VALUES ($1::text, $2::text, $3::text)`,
          [selfMadeInvoice || null, actualInvoice, actualPayee || null],
        );
        added += 1;
        continue;
      }
      const currentSelfMade = display(existing.self_made_invoice).trim();
      const currentPayee = display(existing.actual_payee).trim();
      if (selfMadeInvoice && currentSelfMade && normalize(currentSelfMade) !== normalize(selfMadeInvoice)) {
        throw new Error(`Actual Invoice# "${actualInvoice}" is already linked to Self-Made Invoice# "${currentSelfMade}".`);
      }
      // Blank inputs keep what is already stored.
      const nextSelfMade = currentSelfMade || selfMadeInvoice;
      const nextPayee = actualPayee || currentPayee;
      if (nextSelfMade === currentSelfMade && nextPayee === currentPayee) {
        skipped += 1;
        continue;
      }
      await client.query(
        `UPDATE "TNAOC"."Invoice Relation"
         SET "Self-Made Invoice#" = $2::text, "Actual Payee" = $3::text
         WHERE "ID" = $1`,
        [existing.id, nextSelfMade || null, nextPayee || null],
      );
      updated += 1;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return { added, updated, skipped };
}

function normalizeCBSInvoice(record, index) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error(`CBS row ${index + 1} must be an object.`);
  }
  const values = {};
  for (const column of CBS_INVOICE_COLUMNS) {
    if (!(column in record)) throw new Error(`CBS row ${index + 1} is missing "${column}".`);
    const raw = record[column];
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      values[column] = null;
      continue;
    }
    const value = String(raw).trim();
    if (CBS_INVOICE_NUMERIC_COLUMNS.has(column)) {
      if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) {
        throw new Error(`CBS row ${index + 1} has an invalid "${column}" value.`);
      }
      const numeric = value.replace(/,/g, "");
      values[column] = numeric;
    } else if (CBS_INVOICE_DATE_COLUMNS.has(column)) {
      const date = new Date(`${value}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new Error(`CBS row ${index + 1} has an invalid "${column}" date.`);
      }
      values[column] = value;
    } else if (CBS_INVOICE_TIMESTAMP_COLUMNS.has(column)) {
      const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/.exec(value);
      const date = match ? new Date(`${match[1]}T00:00:00.000Z`) : null;
      if (!match || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[1] ||
        Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4] ?? 0) > 59) {
        throw new Error(`CBS row ${index + 1} has an invalid "${column}" timestamp.`);
      }
      values[column] = value.replace("T", " ");
    } else {
      values[column] = value;
    }
  }
  if (!values.UUID || values.UUID.length > 200) {
    throw new Error(`CBS row ${index + 1} must have a valid UUID.`);
  }
  return values;
}

export async function upsertCBSInvoices(client, records) {
  if (!Array.isArray(records) || !records.length) throw new Error("No CBS invoice rows were provided.");
  if (records.length > 5000) throw new Error("Import no more than 5,000 CBS invoice rows at a time.");
  const normalized = records.map(normalizeCBSInvoice);
  const uuids = new Set();
  for (const record of normalized) {
    if (uuids.has(record.UUID)) throw new Error(`Duplicate CBS UUID "${record.UUID}" in this import.`);
    uuids.add(record.UUID);
  }

  const columnSql = CBS_INVOICE_COLUMNS.map((column) => `"${column}"`).join(", ");
  const updates = CBS_INVOICE_UPDATE_COLUMNS
    .map((column) => `"${column}" = EXCLUDED."${column}"`)
    .join(", ");
  const batchSize = 100;
  for (let offset = 0; offset < normalized.length; offset += batchSize) {
    const batch = normalized.slice(offset, offset + batchSize);
    const values = [];
    const placeholders = batch.map((record, rowIndex) => {
      const row = CBS_INVOICE_COLUMNS.map((column) => record[column]);
      values.push(...row);
      const start = rowIndex * CBS_INVOICE_COLUMNS.length + 1;
      return `(${row.map((_, columnIndex) => `$${start + columnIndex}`).join(", ")})`;
    });
    await client.query(
      `INSERT INTO "TNAOC"."CBSInvoices" (${columnSql}) VALUES ${placeholders.join(", ")} ON CONFLICT ("UUID") DO UPDATE SET ${updates}`,
      values,
    );
  }
  return normalized.length;
}

function normalizeFinanceEPRecord(record, index) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error(`FinanceQueryEP row ${index + 1} must be an object.`);
  }
  const values = {};
  for (const column of FINANCE_EP_COLUMNS) {
    if (!(column in record)) {
      throw new Error(`FinanceQueryEP row ${index + 1} is missing "${column}".`);
    }
    const raw = record[column];
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      values[column] = null;
      continue;
    }
    const value = String(raw).trim();
    if (FINANCE_EP_NUMERIC_COLUMNS.has(column)) {
      if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) {
        throw new Error(`FinanceQueryEP row ${index + 1} has an invalid "${column}" value.`);
      }
      values[column] = value.replace(/,/g, "");
    } else if (FINANCE_EP_DATE_COLUMNS.has(column)) {
      const date = new Date(`${value}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new Error(`FinanceQueryEP row ${index + 1} has an invalid "${column}" date.`);
      }
      values[column] = value;
    } else {
      values[column] = value;
    }
  }
  if (!values["Doc No"] || values["Doc No"].length > 200) {
    throw new Error(`FinanceQueryEP row ${index + 1} must have a valid Doc No.`);
  }
  return values;
}

export async function upsertFinanceQueryEP(client, records) {
  if (!Array.isArray(records) || !records.length) {
    throw new Error("No FinanceQueryEP rows were provided.");
  }
  if (records.length > 5000) {
    throw new Error("Import no more than 5,000 FinanceQueryEP rows at a time.");
  }
  const normalized = records.map(normalizeFinanceEPRecord);
  const docNumbers = new Set();
  for (const record of normalized) {
    if (docNumbers.has(record["Doc No"])) {
      throw new Error(`Duplicate FinanceQueryEP Doc No "${record["Doc No"]}" in this import.`);
    }
    docNumbers.add(record["Doc No"]);
  }

  const columnSql = FINANCE_EP_COLUMNS.map((column) => `"${column}"`).join(", ");
  const updates = FINANCE_EP_COLUMNS
    .filter((column) => column !== "Doc No")
    .map((column) => `"${column}" = EXCLUDED."${column}"`)
    .join(", ");
  const batchSize = 100;
  for (let offset = 0; offset < normalized.length; offset += batchSize) {
    const batch = normalized.slice(offset, offset + batchSize);
    const values = [];
    const placeholders = batch.map((record, rowIndex) => {
      const row = FINANCE_EP_COLUMNS.map((column) => record[column]);
      values.push(...row);
      const start = rowIndex * FINANCE_EP_COLUMNS.length + 1;
      return `(${row.map((_, columnIndex) => `$${start + columnIndex}`).join(", ")})`;
    });
    await client.query(
      `INSERT INTO "TNAOC"."FinanceQueryEP" (${columnSql}) VALUES ${placeholders.join(", ")} ON CONFLICT ("Doc No") DO UPDATE SET ${updates}`,
      values,
    );
  }
  return normalized.length;
}

function normalizeInvoicePoolRecord(record, index) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error(`Invoice Pool row ${index + 1} must be an object.`);
  }
  const values = {};
  for (const column of INVOICE_POOL_COLUMNS) {
    if (!(column in record)) {
      throw new Error(`Invoice Pool row ${index + 1} is missing "${column}".`);
    }
    const raw = record[column];
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      values[column] = null;
      continue;
    }
    const value = String(raw).trim();
    if (INVOICE_POOL_NUMERIC_COLUMNS.has(column)) {
      if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) {
        throw new Error(`Invoice Pool row ${index + 1} has an invalid "${column}" value.`);
      }
      values[column] = value.replace(/,/g, "");
    } else if (INVOICE_POOL_DATE_COLUMNS.has(column)) {
      const date = new Date(`${value}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new Error(`Invoice Pool row ${index + 1} has an invalid "${column}" date.`);
      }
      values[column] = value;
    } else {
      values[column] = value;
    }
  }
  if (!values["Inv No#"] || values["Inv No#"].length > 500) {
    throw new Error(`Invoice Pool row ${index + 1} must have a valid Inv No#.`);
  }
  if (!values["Billing Date"]) {
    throw new Error(`Invoice Pool row ${index + 1} must have a valid Billing Date.`);
  }
  return values;
}

export async function upsertInvoicePool(client, records) {
  if (!Array.isArray(records) || !records.length) {
    throw new Error("No Invoice Pool rows were provided.");
  }
  if (records.length > 10000) {
    throw new Error("Import no more than 10,000 Invoice Pool rows at a time.");
  }
  const normalized = records.map(normalizeInvoicePoolRecord);
  const invoiceKeys = new Set();
  for (const record of normalized) {
    const key = `${record["Inv No#"]}\u0000${record["Billing Date"]}`;
    if (invoiceKeys.has(key)) {
      throw new Error(
        `Duplicate Invoice Pool key ("${record["Inv No#"]}", "${record["Billing Date"]}") in this import.`,
      );
    }
    invoiceKeys.add(key);
  }

  const columnSql = INVOICE_POOL_COLUMNS.map((column) => `"${column}"`).join(", ");
  const updates = INVOICE_POOL_COLUMNS
    .filter((column) => !["Inv No#", "Billing Date"].includes(column))
    .map((column) => `"${column}" = EXCLUDED."${column}"`)
    .join(", ");
  const batchSize = 500;
  for (let offset = 0; offset < normalized.length; offset += batchSize) {
    const batch = normalized.slice(offset, offset + batchSize);
    const values = [];
    const placeholders = batch.map((record, rowIndex) => {
      const row = INVOICE_POOL_COLUMNS.map((column) => record[column]);
      values.push(...row);
      const start = rowIndex * INVOICE_POOL_COLUMNS.length + 1;
      return `(${row.map((_, columnIndex) => `$${start + columnIndex}`).join(", ")})`;
    });
    await client.query(
      `INSERT INTO "TNAOC"."InvoicePool" (${columnSql}) VALUES ${placeholders.join(", ")} ON CONFLICT ("Inv No#", "Billing Date") DO UPDATE SET ${updates}`,
      values,
    );
  }
  return normalized.length;
}
