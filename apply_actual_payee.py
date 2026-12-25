"""Adds [Actual Payee] to Invoice Relation. Run from the repository root:
    python apply_actual_payee.py
Nothing is written unless every edit matches exactly once."""
from pathlib import Path

DOMAIN = "netlify/functions/lib/domain.mjs"
API = "netlify/functions/api.mjs"
UI = "src/main.jsx"
SCHEMA = "db/schema.sql"
TEST = "test/domain.test.mjs"
EDITS = []


def edit(path, old, new):
    EDITS.append((path, old, new))


# 1. Database
edit(SCHEMA, r'''  "Actual Invoice#" text
);''', r'''  "Actual Invoice#" text,
  "Actual Payee" text
);

ALTER TABLE "TNAOC"."Invoice Relation"
  ADD COLUMN IF NOT EXISTS "Actual Payee" text;''')

# 2. Search logic
edit(DOMAIN, r'''"Actual Invoice#" AS actual_invoice FROM''',
     r'''"Actual Invoice#" AS actual_invoice, "Actual Payee" AS actual_payee FROM''')
edit(DOMAIN, r'''  const relatedInvoiceLabels = new Map();
''', r'''  const relatedInvoiceLabels = new Map();
  const actualPayees = new Map();
''')
edit(DOMAIN, r'''    if (!key || !actualKey) continue;
''', r'''    if (!key || !actualKey) continue;
    const payee = normalize(row.actual_payee);
    if (payee) {
      for (const invoiceKey of [key, actualKey]) {
        if (!actualPayees.has(invoiceKey)) actualPayees.set(invoiceKey, []);
        actualPayees.get(invoiceKey).push(payee);
      }
    }
''')
edit(DOMAIN, r'''    relatedInvoiceLabels,
  };''', r'''    relatedInvoiceLabels,
    actualPayees,
  };''')
edit(DOMAIN, r'''function hasAmount(data,''', r'''function hasActualPayee(data, invoiceNo, partyKey) {
  return (data.actualPayees.get(normalize(invoiceNo)) ?? [])
    .some((payee) => payee.includes(partyKey));
}

function hasAmount(data,''')
edit(DOMAIN, r'''      if (partyKey && !normalize(row[5]).includes(partyKey)) continue;
''', r'''      if (partyKey && !normalize(row[5]).includes(partyKey) &&
        !hasActualPayee(data, row[2], partyKey)) continue;
''')
edit(DOMAIN, r'''  const special = invoices.length || amountFilter !== null
    ? await findSpecialMatches(client, invoices, amountFilter)
    : [];
''', r'''  const partyKey = normalize(partyFilter);
  const narrowed = invoices.length > 0 || amountFilter !== null;
  let special = narrowed || partyKey
    ? await findSpecialMatches(client, invoices, amountFilter)
    : [];
  // A payee-only search returns special payments linked through Actual Payee.
  if (!narrowed) special = special.filter((row) => hasActualPayee(data, row[2], partyKey));
''')

# 3. Saving relations (existing pairs can now receive a payee)
edit(DOMAIN, r'''    return { selfMadeInvoice, actualInvoice };
''', r'''    const actualPayee = String(record.actualPayee ?? "").trim();
    if (actualPayee.length > 500) {
      throw new Error(`Invoice relationship ${index + 1} has an Actual Payee that is too long.`);
    }
    return { selfMadeInvoice, actualInvoice, actualPayee };
''')
edit(DOMAIN, r'''  let skipped = 0;
''', r'''  let skipped = 0;
  let updated = 0;
''')
edit(DOMAIN, r'''("Self-Made Invoice#", "Actual Invoice#")
         SELECT $1, $2
''', r'''("Self-Made Invoice#", "Actual Invoice#", "Actual Payee")
         SELECT $1, $2, $3::text
''')
edit(DOMAIN, r'''        [record.selfMadeInvoice, record.actualInvoice],
      );
      if (rows.length) added += 1;
      else skipped += 1;
''', r'''        [record.selfMadeInvoice, record.actualInvoice, record.actualPayee || null],
      );
      if (rows.length) {
        added += 1;
        continue;
      }
      if (record.actualPayee) {
        const changed = await client.query(
          `UPDATE "TNAOC"."Invoice Relation"
           SET "Actual Payee" = $3::text
           WHERE LOWER(BTRIM("Self-Made Invoice#")) = LOWER($1)
             AND LOWER(BTRIM("Actual Invoice#")) = LOWER($2)
             AND "Actual Payee" IS DISTINCT FROM $3::text
           RETURNING "ID"`,
          [record.selfMadeInvoice, record.actualInvoice, record.actualPayee],
        );
        if (changed.rows.length) {
          updated += 1;
          continue;
        }
      }
      skipped += 1;
''')
edit(DOMAIN, r'''  return { added, skipped };''', r'''  return { added, updated, skipped };''')

# Payee dropdown
edit(API, r'''          UNION ALL SELECT "Payee" FROM "TNAOC"."FinanceQueryEP"
''', r'''          UNION ALL SELECT "Payee" FROM "TNAOC"."FinanceQueryEP"
          UNION ALL SELECT "Actual Payee" FROM "TNAOC"."Invoice Relation"
''')

# Web page
edit(UI, r'''<InvoiceRelationsTab busy={action.busy}''',
     r'''<InvoiceRelationsTab parties={parties} busy={action.busy}''')
edit(UI, r'''                `${result.added} Invoice Relation pair(s) added; ${result.skipped} existing pair(s) skipped.`,
              );
''', r'''                `${result.added} Invoice Relation pair(s) added; ${result.updated} payee(s) updated; ${result.skipped} existing pair(s) skipped.`,
              );
              loadParties().catch(() => {});
''')
edit(UI, r'''function InvoiceRelationsTab({ busy, onSave }) {
  const [form, setForm] = useState({ selfMadeInvoice: "", actualInvoice: "" });''',
     r'''function InvoiceRelationsTab({ parties, busy, onSave }) {
  const [form, setForm] = useState({ selfMadeInvoice: "", actualInvoice: "", actualPayee: "" });''')
edit(UI, r'''    setForm({ selfMadeInvoice: "", actualInvoice: "" });
''', r'''    setForm({ selfMadeInvoice: "", actualInvoice: "", actualPayee: "" });
''')
edit(UI, r'''update("actualInvoice", event.target.value)} />
          </label>
''', r'''update("actualInvoice", event.target.value)} />
          </label>
          <label className="field">
            <span>Actual Payee <em>optional</em></span>
            <input list="relation-payee-options" maxLength={500} value={form.actualPayee} onChange={(event) => update("actualPayee", event.target.value)} />
            <datalist id="relation-payee-options">{parties.map((name) => <option key={name} value={name} />)}</datalist>
          </label>
''')
edit(UI, r'''Existing invoice pairs are skipped. New pairs are added to TNAOC Invoice Relation.''',
     r'''New pairs are added to TNAOC Invoice Relation. For an existing pair, entering an Actual Payee updates it.''')
edit(UI, r'''            { key: "actualInvoice", label: "Actual Invoice#" },
''', r'''            { key: "actualInvoice", label: "Actual Invoice#" },
            { key: "actualPayee", label: "Actual Payee" },
''')
edit(UI, r'''Vendor/payee applies only to regular records; special payments match by amount or invoice.''',
     r'''Vendor/payee also matches Actual Payee from Invoice Relations.''')
edit(UI, r'''Vendor/payee applies to regular records only. Special payments are matched by amount or invoice number.''',
     r'''Vendor/payee also matches Actual Payee from Invoice Relations. On its own, it finds special payments only through Actual Payee.''')

# Existing test
edit(TEST, r'''{ added: 1, skipped: 1 }''', r'''{ added: 1, updated: 0, skipped: 1 }''')


def main():
    texts, crlf, problems = {}, {}, []
    for path, old, new in EDITS:
        if path not in texts:
            raw = Path(path).read_bytes().decode("utf-8")
            crlf[path] = "\r\n" in raw
            texts[path] = raw.replace("\r\n", "\n")
        count = texts[path].count(old)
        if count != 1:
            problems.append(f"{path}: found {count} matches for {old[:60]!r}")
            continue
        texts[path] = texts[path].replace(old, new)
    if problems:
        raise SystemExit("No files changed:\n" + "\n".join(problems))
    for path, text in texts.items():
        if crlf[path]:
            text = text.replace("\n", "\r\n")
        Path(path).write_bytes(text.encode("utf-8"))
        print("updated", path)


if __name__ == "__main__":
    main()
