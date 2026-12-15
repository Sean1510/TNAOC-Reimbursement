import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const TABS = [
  ["search", "Check Payments"],
  ["process", "In Process"],
  ["special", "Add Special Payment"],
  ["unmailed", "Unmailed Invoices"],
  ["notes", "Delivery Notes"],
  ["lookup", "InvoicePool Lookup"],
  ["payee", "QueryEP by Payee"],
];

const MAIL_COLUMNS = [
  ["type", "Record type"],
  ["invoice", "Invoice number(s)"],
  ["key", "QueryEP Doc No / Special ID"],
  ["amount", "Amount"],
  ["party", "Vendor / Payee"],
  ["status", "QueryEP Status"],
  ["srStatus", "SR Status"],
  ["mailedDate", "Mailed Date"],
  ["tracking", "Tracking #"],
  ["note", "Delivery Note"],
  ["mailStatus", "Mail Status"],
];

const tabsByIndex = Object.fromEntries(TABS.map(([key, label]) => [key, label]));

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`The server returned an unreadable response (${response.status}).`);
  }
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function Table({ columns, rows, selectable = false, selected = [], onSelectionChange, empty = "No records to display." }) {
  const selection = new Set(selected);
  const setRow = (index, checked) => {
    const next = new Set(selection);
    if (checked) next.add(index);
    else next.delete(index);
    onSelectionChange?.([...next].sort((a, b) => a - b));
  };
  const copy = async (indexes) => {
    const values = [
      columns.map((column) => column.label),
      ...indexes.map((index) =>
        columns.map((column) => {
          const row = rows[index];
          return String(Array.isArray(row) ? row[column.key] ?? "" : row[column.key] ?? "");
        }),
      ),
    ];
    await navigator.clipboard.writeText(values.map((row) => row.join("\t")).join("\n"));
  };

  return (
    <div className="table-shell">
      {selectable && (
        <div className="table-actions">
          <button className="button button-light button-small" onClick={() => onSelectionChange?.(rows.map((_, index) => index))}>Select all</button>
          <button className="button button-light button-small" onClick={() => onSelectionChange?.([])}>Deselect all</button>
          <button
            className="button button-light button-small"
            disabled={!selected.length}
            onClick={() => copy(selected)}
          >Copy selected</button>
          <button
            className="button button-light button-small"
            disabled={!rows.length}
            onClick={() => copy(rows.map((_, index) => index))}
          >Copy all</button>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {selectable && <th className="select-cell">Select</th>}
              {columns.map((column) => <th key={column.key}>{column.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.id ?? row.key ?? index}>
                {selectable && (
                  <td className="select-cell">
                    <input
                      type="checkbox"
                      aria-label={`Select row ${index + 1}`}
                      checked={selection.has(index)}
                      onChange={(event) => setRow(index, event.target.checked)}
                    />
                  </td>
                )}
                {columns.map((column) => (
                  <td key={column.key}>
                    {String(Array.isArray(row) ? row[column.key] ?? "" : row[column.key] ?? "")}
                  </td>
                ))}
              </tr>
            ))}
            {!rows.length && <tr><td className="empty-cell" colSpan={columns.length + Number(selectable)}>{empty}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const run = async (callback) => {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await callback();
      return result;
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : String(issue));
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, success, setError, setSuccess, run };
}

function Login({ onLogin }) {
  const { busy, error, run } = useAction();
  const [password, setPassword] = useState("");
  const submit = async (event) => {
    event.preventDefault();
    const result = await run(() => api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }));
    if (result?.authenticated) onLogin();
  };
  return (
    <main className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="brand-mark">T</div>
        <p className="eyebrow">TNAOC FINANCE</p>
        <h1>Reimbursement workspace</h1>
        <p className="muted">Enter the access password configured for this Netlify site.</p>
        {error && <div className="notice notice-error" role="alert">{error}</div>}
        <label className="field">
          <span>Workspace password</span>
          <input
            autoFocus
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        <button className="button button-primary full-width" disabled={busy}>
          {busy ? "Signing in..." : "Sign in"}
        </button>
      </form>
    </main>
  );
}

function App() {
  const [authenticated, setAuthenticated] = useState(null);
  const [tab, setTab] = useState("search");
  const [parties, setParties] = useState([]);
  const [payees, setPayees] = useState([]);
  const [rows, setRows] = useState([]);
  const [columns, setColumns] = useState([]);
  const [mailRows, setMailRows] = useState([]);
  const [selected, setSelected] = useState([]);
  const action = useAction();

  const loadParties = useCallback(async () => {
    const [partyResult, payeeResult] = await Promise.all([
      api("/api/parties"),
      api("/api/invoice-pool/payees"),
    ]);
    setParties(partyResult.values);
    setPayees(payeeResult.payees);
  }, []);

  useEffect(() => {
    api("/api/auth/session")
      .then(async (result) => {
        setAuthenticated(result.authenticated);
        if (result.authenticated) await loadParties();
      })
      .catch((error) => {
        action.setError(error.message);
        setAuthenticated(false);
      });
  }, [loadParties]);

  useEffect(() => {
    setSelected([]);
    setRows([]);
    setColumns([]);
    setMailRows([]);
  }, [tab]);

  const invoke = async (callback, message) => {
    const result = await action.run(callback);
    if (result !== undefined && message) action.setSuccess(message(result));
    return result;
  };

  const signOut = async () => {
    await invoke(() => api("/api/auth/logout", { method: "POST", body: "{}" }));
    setAuthenticated(false);
    setRows([]);
    setMailRows([]);
  };

  if (authenticated === null) {
    return <main className="login-page"><p className="muted">Connecting to the reimbursement workspace...</p></main>;
  }
  if (!authenticated) return <Login onLogin={async () => {
    setAuthenticated(true);
    try {
      await loadParties();
      action.setError("");
    } catch (error) {
      action.setError(error.message);
    }
  }} />;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#home" onClick={(event) => { event.preventDefault(); setTab("search"); }}>
          <span className="brand-mark small">T</span>
          <span><strong>TNAOC</strong><small>Reimbursement</small></span>
        </a>
        <div className="topbar-right">
          <span className="secure-label"><i /> Secure workspace</span>
          <button className="button button-light button-small" onClick={signOut}>Sign out</button>
        </div>
      </header>
      <div className="workspace">
        <aside className="sidebar">
          <p className="eyebrow side-eyebrow">WORKSPACE</p>
          <nav aria-label="Workspace sections">
            {TABS.map(([key, label]) => (
              <button
                key={key}
                className={`nav-item ${tab === key ? "active" : ""}`}
                onClick={() => setTab(key)}
              >
                <span className="nav-indicator" />
                {label}
              </button>
            ))}
          </nav>
          <div className="side-foot">
            <span className="connection-dot" /> Connected to reimbursement data
          </div>
        </aside>
        <main className="content">
          <div className="page-heading">
            <div>
              <p className="eyebrow">TNAOC · FINANCE OPERATIONS</p>
              <h1>{tabsByIndex[tab]}</h1>
            </div>
            <span className="page-badge">Internal</span>
          </div>
          {action.error && <div className="notice notice-error" role="alert">{action.error}</div>}
          {action.success && <div className="notice notice-success" role="status">{action.success}</div>}
          {tab === "search" && <SearchTab parties={parties} busy={action.busy} onSearch={async (criteria) => {
            const result = await invoke(() => api("/api/search", { method: "POST", body: JSON.stringify(criteria) }));
            if (result) {
              setRows(result.rows);
              setColumns(result.columns.map((label, index) => ({ key: index, label })));
              action.setSuccess(`${result.rows.length} matching record(s) found.${result.partyAppliesToRegularOnly ? " Vendor/payee applies only to regular records; special payments match by amount or invoice." : ""}`);
            }
          }} onClear={() => { setRows([]); setColumns([]); action.setError(""); action.setSuccess(""); }} rows={rows} columns={columns} selected={selected} onSelected={setSelected} />}
          {tab === "process" && <ProcessTab busy={action.busy} rows={rows} columns={columns} selected={selected} onSelected={setSelected} onRefresh={async () => {
            const result = await invoke(() => api("/api/process"));
            if (result) {
              setRows(result.rows);
              setColumns(result.columns.map((label, index) => ({ key: index, label })));
              action.setSuccess(`${result.rows.length} item(s) in process; nearest-to-payment items appear first.`);
            }
          }} />}
          {tab === "special" && <SpecialTab busy={action.busy} onSave={async (records) => {
            const result = await invoke(() => api("/api/special-payments", { method: "POST", body: JSON.stringify({ records }) }));
            if (result) action.setSuccess(`${result.count} Special Payment record(s) added.`);
            return result;
          }} />}
          {tab === "unmailed" && <MailTab
            busy={action.busy}
            rows={mailRows}
            selected={selected}
            onSelected={setSelected}
            onRefresh={async () => {
              const result = await invoke(() => api("/api/mail?unmailed=true"));
              if (result) {
                setMailRows(result.records);
                action.setSuccess(`${result.records.length} unmailed invoice record(s).`);
              }
            }}
            onUpdate={async (payload) => {
              const result = await invoke(() => api("/api/mail", { method: "POST", body: JSON.stringify(payload) }));
              if (result) {
                setSelected([]);
                const refreshed = await action.run(() => api("/api/mail?unmailed=true"));
                if (refreshed) {
                  setMailRows(refreshed.records);
                  action.setSuccess(`${result.count} record(s) marked as mailed.`);
                }
              }
            }}
          />}
          {tab === "notes" && <NotesTab
            busy={action.busy}
            rows={mailRows}
            selected={selected}
            onSelected={setSelected}
            onRefresh={async () => {
              const result = await invoke(() => api("/api/mail?unmailed=false"));
              if (result) {
                setMailRows(result.records);
                action.setSuccess(`${result.records.length} mailed or unmailed record(s).`);
              }
            }}
            onSave={async (target, note) => {
              const result = await invoke(() => api("/api/mail/note", { method: "PUT", body: JSON.stringify({ target, note }) }));
              if (result) action.setSuccess("Delivery note saved.");
            }}
          />}
          {tab === "lookup" && <InvoiceLookupTab busy={action.busy} onLookup={async (invoices) => {
            const result = await invoke(() => api("/api/invoice-lookup", { method: "POST", body: JSON.stringify({ invoices }) }));
            if (result) {
              setRows(result.rows);
              setColumns([
                { key: "invoice", label: "Invoice number" },
                { key: "document", label: "EP#" },
                { key: "paidAmount", label: "Paid amount" },
                { key: "result", label: "Result" },
              ]);
              action.setSuccess(`${result.rows.length} invoice lookup result(s).`);
            }
          }} rows={rows} columns={columns} selected={selected} onSelected={setSelected} />}
          {tab === "payee" && <PayeeTab busy={action.busy} payees={payees} onQuery={async (payee, paymentStatus) => {
            const result = await invoke(() => api("/api/invoice-pool/query", { method: "POST", body: JSON.stringify({ payee, paymentStatus }) }));
            if (result) {
              setRows(result.rows);
              const keys = result.rows.length ? Object.keys(result.rows[0]) : [];
              setColumns(keys.map((key) => ({ key, label: key })));
              action.setSuccess(`${result.rows.length} matching InvoicePool record(s).`);
            }
          }} rows={rows} columns={columns} selected={selected} onSelected={setSelected} />}
        </main>
      </div>
    </div>
  );
}

function SearchTab({ parties, busy, onSearch, onClear, rows, columns, selected, onSelected }) {
  const [amount, setAmount] = useState("");
  const [party, setParty] = useState("");
  const [invoices, setInvoices] = useState("");
  return (
    <>
      <section className="card">
        <div className="card-heading"><div><h2>Search criteria</h2><p>Search regular reimbursements and special payments.</p></div></div>
        <form className="search-form" onSubmit={(event) => { event.preventDefault(); onSearch({ amount, party, invoices }); }}>
          <label className="field"><span>Exact amount</span><input inputMode="decimal" placeholder="e.g. 1234.56" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
          <label className="field"><span>Vendor / Payee contains</span><input list="party-options" placeholder="Choose or type a name" value={party} onChange={(event) => setParty(event.target.value)} /><datalist id="party-options">{parties.map((name) => <option key={name} value={name} />)}</datalist></label>
          <label className="field field-wide"><span>Invoice number(s)</span><textarea rows="3" placeholder="One per line, or separated by commas or semicolons" value={invoices} onChange={(event) => setInvoices(event.target.value)} /></label>
          <div className="form-actions"><button className="button button-primary" disabled={busy}>Check all payments</button><button type="button" className="button button-light" onClick={() => { setAmount(""); setParty(""); setInvoices(""); onClear(); }}>Clear</button></div>
          <p className="helper-text field-wide">Vendor/payee applies to regular records only. Special payments are matched by amount or invoice number.</p>
        </form>
      </section>
      <section className="card results-card"><div className="card-heading"><div><h2>Payment results</h2><p>{rows.length ? `${rows.length} row(s)` : "Run a search to see matching records."}</p></div></div><Table columns={columns} rows={rows} selectable selected={selected} onSelectionChange={onSelected} /></section>
    </>
  );
}

function ProcessTab({ busy, rows, columns, selected, onSelected, onRefresh }) {
  return (
    <section className="card results-card">
      <div className="card-heading"><div><h2>Next actions</h2><p>Items closest to payment are listed first.</p></div><button className="button button-primary" disabled={busy} onClick={onRefresh}>Refresh In Process</button></div>
      <Table columns={columns} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Select Refresh In Process to load current items." />
    </section>
  );
}

function SpecialTab({ busy, onSave }) {
  const [form, setForm] = useState({ amount: "", invoice: "", mailedDate: "", tracking: "", note: "" });
  const [records, setRecords] = useState([]);
  const [checked, setChecked] = useState([]);
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const add = (event) => {
    event.preventDefault();
    if (!form.amount.trim() || !form.invoice.trim()) return;
    setRecords((current) => [...current, { ...form, id: crypto.randomUUID() }]);
    setForm({ amount: "", invoice: "", mailedDate: "", tracking: "", note: "" });
  };
  const save = async () => {
    const result = await onSave(records);
    if (result) setRecords([]);
  };
  return (
    <>
      <section className="card">
        <div className="card-heading"><div><h2>New Special Payment</h2><p>Add individual entries to a batch, then save them together.</p></div></div>
        <form className="search-form" onSubmit={add}>
          <label className="field"><span>Amount</span><input required inputMode="decimal" value={form.amount} onChange={(event) => update("amount", event.target.value)} placeholder="1234.56" /></label>
          <label className="field"><span>Invoice #</span><input required value={form.invoice} onChange={(event) => update("invoice", event.target.value)} /></label>
          <label className="field"><span>Mailed Date <em>optional</em></span><input type="date" value={form.mailedDate} onChange={(event) => update("mailedDate", event.target.value)} /></label>
          <label className="field"><span>Tracking # <em>optional</em></span><input value={form.tracking} onChange={(event) => update("tracking", event.target.value)} /></label>
          <label className="field field-wide"><span>Note <em>optional</em></span><textarea rows="2" value={form.note} onChange={(event) => update("note", event.target.value)} /></label>
          <div className="form-actions"><button className="button button-light">Add to batch</button></div>
        </form>
      </section>
      <section className="card results-card">
        <div className="card-heading"><div><h2>Unsaved batch</h2><p>{records.length} record(s) queued.</p></div><div className="button-row"><button className="button button-light" disabled={!checked.length} onClick={() => { setRecords(records.filter((_, index) => !checked.includes(index))); setChecked([]); }}>Remove selected</button><button className="button button-light" disabled={!records.length} onClick={() => { setRecords([]); setChecked([]); }}>Clear batch</button><button className="button button-primary" disabled={busy || !records.length} onClick={save}>Save batch</button></div></div>
        <Table columns={[
          { key: "amount", label: "Amount" }, { key: "invoice", label: "Invoice #" },
          { key: "mailedDate", label: "Mailed Date" }, { key: "tracking", label: "Tracking #" },
          { key: "note", label: "Note" },
        ]} rows={records} selectable selected={checked} onSelectionChange={setChecked} empty="Add one or more records to the batch." />
      </section>
    </>
  );
}

function MailTab({ busy, rows, selected, onSelected, onRefresh, onUpdate }) {
  const [mailedDate, setMailedDate] = useState("");
  const [tracking, setTracking] = useState("");
  return (
    <section className="card results-card">
      <div className="card-heading"><div><h2>Unmailed records</h2><p>Regular records need blank tracking and no delivery note; special payments need blank tracking.</p></div><button className="button button-primary" disabled={busy} onClick={onRefresh}>Refresh unmailed invoices</button></div>
      <Table columns={MAIL_COLUMNS.map(([key, label]) => ({ key, label }))} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Refresh the list to load unmailed records." />
      <div className="inline-form">
        <label className="field"><span>Mailed Date</span><input type="date" value={mailedDate} onChange={(event) => setMailedDate(event.target.value)} /></label>
        <label className="field"><span>Tracking #</span><input value={tracking} onChange={(event) => setTracking(event.target.value)} /></label>
        <button className="button button-primary" disabled={busy || !selected.length} onClick={() => {
          const targets = selected.map((index) => ({ table: rows[index].table, key: rows[index].key }));
          onUpdate({ targets, mailedDate, tracking });
        }}>Update selected</button>
      </div>
      <p className="helper-text">Select one or more records to apply the same mailed date and tracking number. Edit delivery notes in the Delivery Notes tab.</p>
    </section>
  );
}

function NotesTab({ busy, rows, selected, onSelected, onRefresh, onSave }) {
  const [note, setNote] = useState("");
  const current = selected.length === 1 ? rows[selected[0]] : null;
  useEffect(() => setNote(current?.note ?? ""), [current?.key, current?.table, current?.note]);
  return (
    <section className="card results-card">
      <div className="card-heading"><div><h2>Delivery records</h2><p>FinanceQueryEP is limited to App = YIWU XIANG; Special Payment records are also included.</p></div><button className="button button-primary" disabled={busy} onClick={onRefresh}>Refresh delivery records</button></div>
      <Table columns={MAIL_COLUMNS.map(([key, label]) => ({ key, label }))} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Refresh the list to load delivery records." />
      <div className="note-editor">
        <label className="field"><span>Delivery note {current ? `— ${current.invoice || current.key}` : "— select exactly one record"}</span><textarea rows="3" disabled={!current} value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <button className="button button-primary" disabled={busy || !current} onClick={() => onSave({ table: current.table, key: current.key }, note)}>Save note</button>
      </div>
    </section>
  );
}

function InvoiceLookupTab({ busy, onLookup, rows, columns, selected, onSelected }) {
  const [invoices, setInvoices] = useState("");
  return (
    <>
      <section className="card">
        <div className="card-heading"><div><h2>InvoicePool Lookup</h2><p>Find invoice references and related QueryEP payment details.</p></div></div>
        <form className="search-form" onSubmit={(event) => { event.preventDefault(); onLookup(invoices); }}>
          <label className="field field-wide"><span>Invoice number(s)</span><textarea rows="5" value={invoices} onChange={(event) => setInvoices(event.target.value)} placeholder="One per line, or separated by commas or tabs" /></label>
          <div className="form-actions"><button className="button button-primary" disabled={busy}>Check invoices</button><button type="button" className="button button-light" onClick={() => { setInvoices(""); onSelected([]); }}>Clear input</button></div>
        </form>
      </section>
      <section className="card results-card"><div className="card-heading"><div><h2>Lookup results</h2><p>Use Copy selected or Copy all to copy tab-separated rows.</p></div></div><Table columns={columns} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Enter invoice numbers and select Check invoices." /></section>
    </>
  );
}

function PayeeTab({ busy, payees, onQuery, rows, columns, selected, onSelected }) {
  const [payee, setPayee] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("");
  return (
    <section className="card results-card">
      <div className="card-heading"><div><h2>Approved QueryEP entries</h2><p>Search InvoicePool records by payee and paid status.</p></div></div>
      <div className="inline-form payee-form">
        <label className="field"><span>Payee</span><select value={payee} onChange={(event) => setPayee(event.target.value)}><option value="">Select a payee</option>{payees.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
        <fieldset className="radio-group"><legend>Payment status</legend><label><input type="radio" name="payment-status" value="paid" checked={paymentStatus === "paid"} onChange={() => setPaymentStatus("paid")} /> Paid</label><label><input type="radio" name="payment-status" value="unpaid" checked={paymentStatus === "unpaid"} onChange={() => setPaymentStatus("unpaid")} /> Unpaid</label></fieldset>
        <button className="button button-primary" disabled={busy || !payee || !paymentStatus} onClick={() => onQuery(payee, paymentStatus)}>Run query</button>
      </div>
      <Table columns={columns} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Select a payee, choose Paid or Unpaid, and run the query." />
    </section>
  );
}

export default App;

createRoot(document.getElementById("root")).render(<App />);
