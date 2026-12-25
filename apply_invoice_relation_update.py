"""Invoice Relation rules: Actual Invoice# is required and unique, a non-blank
Self-Made Invoice# is unique, and each record needs a Self-Made Invoice#, an
Actual Payee, or both. Run from the repository root:
    python apply_invoice_relation_update.py
Includes the Actual Payee column. No earlier script is needed.
Nothing is written unless every change can be applied."""
from pathlib import Path

DOMAIN = "netlify/functions/lib/domain.mjs"
UI = "src/main.jsx"
SCHEMA = "db/schema.sql"
TEST = "test/domain.test.mjs"
EDITS = []


def edit(path, old, new):
    EDITS.append(("edit", path, old, new))


def between(path, start, end, new):
    """Replaces everything from start up to (not including) end."""
    EDITS.append(("between", path, (start, end), new))


# Database
edit(SCHEMA, r'''  ADD COLUMN IF NOT EXISTS "Actual Payee" text;''',
     r'''  ADD COLUMN IF NOT EXISTS "Actual Payee" text;

ALTER TABLE "TNAOC"."Invoice Relation"
  ALTER COLUMN "Self-Made Invoice#" DROP NOT NULL,
  ALTER COLUMN "Actual Invoice#" SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRelation_actual_uniq"
  ON "TNAOC"."Invoice Relation" (LOWER(BTRIM("Actual Invoice#")));

CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRelation_self_made_uniq"
  ON "TNAOC"."Invoice Relation" (LOWER(BTRIM("Self-Made Invoice#")))
  WHERE BTRIM("Self-Made Invoice#") <> '';''')

# Search: keep payees from rows that have no Self-Made Invoice#
edit(DOMAIN, r'''    if (!key || !actualKey) continue;''', r'''    if (!actualKey) continue;''')
edit(DOMAIN, r'''of [key, actualKey]) {''', r'''of [key, actualKey].filter(Boolean)) {''')
edit(DOMAIN, r'''    if (!relatedInvoices.has(key)) relatedInvoices.set(key, []);''',
     r'''    if (!key) continue;
    if (!relatedInvoices.has(key)) relatedInvoices.set(key, []);''')
edit(DOMAIN, r'''  return (data.actualPayees.get(normalize(invoiceNo)) ?? [])
    .some((payee) => payee.includes(partyKey));''',
     r'''  const key = normalize(invoiceNo);
  const keys = [key, ...(data.relatedInvoices.get(key) ?? []).map(normalize)];
  return keys.some((item) =>
    (data.actualPayees.get(item) ?? []).some((payee) => payee.includes(partyKey)));''')

# Saving
edit(DOMAIN, r'''    if (!selfMadeInvoice || selfMadeInvoice.length > 500) {''',
     r'''    if (selfMadeInvoice.length > 500) {''')
edit(DOMAIN, r'''    return { selfMadeInvoice, actualInvoice, actualPayee };''',
     r'''    if (!selfMadeInvoice && !actualPayee) {
      throw new Error(`Invoice relationship ${index + 1} needs a Self-Made Invoice# or an Actual Payee.`);
    }
    return { selfMadeInvoice, actualInvoice, actualPayee };''')
between(DOMAIN, "  const pairs = new Set();", "function normalizeCBSInvoice(",
        r'''  const actualKeys = new Set();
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

''')

# Web page
edit(UI, r'''useState({ selfMadeInvoice: "", actualInvoice: "", actualPayee: "" });''',
     r'''useState({ selfMadeInvoice: "", actualInvoice: "", actualPayee: "" });
  const [formError, setFormError] = useState("");''')
edit(UI, r'''    if (!form.selfMadeInvoice.trim() || !form.actualInvoice.trim()) return;''',
     r'''    if (!form.actualInvoice.trim() || (!form.selfMadeInvoice.trim() && !form.actualPayee.trim())) {
      setFormError("Enter Actual Invoice#, plus Self-Made Invoice#, Actual Payee, or both.");
      return;
    }
    setFormError("");''')
edit(UI, r'''<span>Self-Made Invoice#</span>''', r'''<span>Self-Made Invoice# <em>optional with a payee</em></span>''')
edit(UI, r'''<input required maxLength={500} value={form.selfMadeInvoice}''',
     r'''<input maxLength={500} value={form.selfMadeInvoice}''')
edit(UI, r'''<span>Actual Payee <em>optional</em></span>''',
     r'''<span>Actual Payee <em>optional with a self-made invoice</em></span>''')
edit(UI, r'''          <div className="form-actions">
            <button className="button button-light">Add to batch</button>''',
     r'''          {formError && <div className="notice notice-error field-wide" role="alert">{formError}</div>}
          <div className="form-actions">
            <button className="button button-light">Add to batch</button>''')
edit(UI, r'''Link a self-made invoice number to its actual invoice number.''',
     r'''Link an actual invoice number to a self-made invoice number, an actual payee, or both.''')
between(UI, '<p className="helper-text">New ', "      </section>",
        '<p className="helper-text">Each Actual Invoice# has one record. Saving it again can add a missing Self-Made Invoice# or change the Actual Payee.</p>\n')
edit(UI, r'''${result.updated} payee(s) updated; ${result.skipped} existing pair(s) skipped.''',
     r'''${result.updated} record(s) updated; ${result.skipped} unchanged.''')

# Tests
between(TEST, 'test("Invoice Relation adds new pairs', 'test("Special Payment inserts',
        r'''test("Invoice Relation adds new pairs, fills gaps, and rejects conflicting links", async () => {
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

''')


# Actual Payee column in every result table
API = "netlify/functions/api.mjs"

edit(DOMAIN, r'''const payee = normalize(row.actual_payee);''', r'''const payee = display(row.actual_payee).trim();''')
edit(DOMAIN, r'''function hasActualPayee(data, invoiceNo, partyKey) {
  const key = normalize(invoiceNo);
  const keys = [key, ...(data.relatedInvoices.get(key) ?? []).map(normalize)];
  return keys.some((item) =>
    (data.actualPayees.get(item) ?? []).some((payee) => payee.includes(partyKey)));
}
''', r'''function actualPayeesFor(data, invoiceNo) {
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
''')
edit(DOMAIN, r'''export function formatResultRow(row, includeApp = true) {
  return [
    ...row.slice(0, 6),
''', r'''export function formatResultRow(row, includeApp = true, actualPayee = "") {
  return [
    ...row.slice(0, 6),
    actualPayee,
''')
# Check Payments
edit(DOMAIN, r'''return rows.map((row) => formatResultRow(row));''',
     r'''return rows.map((row) => formatResultRow(row, true, actualPayeesFor(data, row[2]).join(" / ")));''')
# In Process
edit(DOMAIN, r'''formatResultRow(row, false), nextStep, priority''',
     r'''formatResultRow(row, false, actualPayeesFor(data, row[2]).join(" / ")), nextStep, priority''')
edit(DOMAIN, r'''formatResultRow(row, false), nextStep: "Mail''',
     r'''formatResultRow(row, false, actualPayeesFor(data, row[2]).join(" / ")), nextStep: "Mail''')
# Unmailed Invoices and Delivery Notes
edit(DOMAIN, r'''        party: display(ep.payee),
''', r'''        party: display(ep.payee),
        actualPayee: [...new Set((invoicesByDocument.get(normalize(ep.document_no)) ?? [])
          .flatMap((invoice) => actualPayeesFor(data, invoice)))].join(" / "),
''')
edit(DOMAIN, r'''      party: "",
''', r'''      party: "",
      actualPayee: actualPayeesFor(data, special.invoice).join(" / "),
''')
edit(UI, r'''  ["party", "Vendor / Payee"],''', r'''  ["party", "Vendor / Payee"],
  ["actualPayee", "Actual Payee"],''')
edit(API, r'''"Vendor / Payee", "FinanceQueryEP App",''', r'''"Vendor / Payee", "Actual Payee", "FinanceQueryEP App",''')
edit(API, r'''"Vendor / Payee", "CBS Status",''', r'''"Vendor / Payee", "Actual Payee", "CBS Status",''')

# Tests: columns after Vendor / Payee move one place to the right
edit(TEST, r'''      if (sql.includes('FROM "TNAOC"."Invoice Relation"') || sql.includes('FROM "TNAOC"."Special Payment"')) {''',
     r'''      if (sql.includes('FROM "TNAOC"."Invoice Relation"')) {
        return { rows: [{ self_made_invoice: null, actual_invoice: "INV-1", actual_payee: "Jane Doe" }] };
      }
      if (sql.includes('FROM "TNAOC"."Special Payment"')) {''')
edit(TEST, r'''  assert.equal(results[0][9], "EP-1");
  assert.equal(results[0][11], "Approved");
  assert.equal(results[0][13], "QueryEP");''', r'''  assert.equal(results[0][6], "Jane Doe");
  assert.equal(results[0][10], "EP-1");
  assert.equal(results[0][12], "Approved");
  assert.equal(results[0][14], "QueryEP");
  assert.equal((await findCombinedMatches(client, [], null, "jane")).length, 1);''')
edit(TEST, r'''  assert.equal(process[0][19], "Mail invoice to Vancouver");''', r'''  assert.equal(process[0][6], "Jane Doe");
  assert.equal(process[0][20], "Mail invoice to Vancouver");''')


def main():
    texts, crlf, problems = {}, {}, []
    for kind, path, old, new in EDITS:
        if path not in texts:
            raw = Path(path).read_bytes().decode("utf-8")
            crlf[path] = "\r\n" in raw
            texts[path] = raw.replace("\r\n", "\n")
        text = texts[path]
        if new in text:
            continue  # already applied
        if kind == "between":
            start, end = old
            i = text.find(start)
            j = text.find(end, i + 1)
            if text.count(start) != 1 or j < 0:
                problems.append(f"{path}: could not locate {start[:60]!r}")
                continue
            texts[path] = text[:i] + new + text[j:]
            continue
        if text.count(old) != 1:
            problems.append(f"{path}: found {text.count(old)} matches for {old[:60]!r}")
            continue
        texts[path] = text.replace(old, new)
    if problems:
        raise SystemExit("No files changed:\n" + "\n".join(problems))
    for path, text in texts.items():
        if crlf[path]:
            text = text.replace("\n", "\r\n")
        Path(path).write_bytes(text.encode("utf-8"))
        print("updated", path)


if __name__ == "__main__":
    main()
