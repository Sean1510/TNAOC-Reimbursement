import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import coscoShippingLogo from "./assets/cosco-shipping-logo.webp";
import "./styles.css";

const NAV_GROUPS = [
  {
    id: "data-preparation",
    label: "1. Data Preparation",
    hint: "Recommended before payment review",
    tabs: [
      ["cbsImport", "Import CBS Data"],
      ["invoicePoolImport", "Import Invoice Pool"],
      ["financeEpImport", "Import FinanceQueryEP"],
    ],
  },
  {
    id: "payment-workflow",
    label: "2. Payment Workflow",
    tabs: [
      ["search", "Check Payments"],
      ["process", "In Process"],
    ],
  },
  {
    id: "workspace-tools",
    label: "3. Workspace Tools",
    tabs: [
      ["special", "Add Special Payment"],
      ["unmailed", "Unmailed Invoices"],
      ["notes", "Delivery Notes"],
      ["invoicePoolComments", "Invoice Pool Comments"],
      ["invoiceRelations", "Invoice Relations"],
    ],
  },
];
const TABS = NAV_GROUPS.flatMap((group) => group.tabs);

const MAIL_COLUMNS = [
  ["type", "Record type"],
  ["invoice", "Invoice number(s)"],
  ["key", "QueryEP Doc No / Special ID"],
  ["amount", "Amount"],
  ["party", "Vendor / Payee"],
  ["actualPayee", "Actual Payee"],
  ["status", "QueryEP Status"],
  ["srStatus", "SR Status"],
  ["mailedDate", "Mailed Date"],
  ["tracking", "Tracking #"],
  ["note", "Delivery Note"],
  ["mailStatus", "Mail Status"],
];

const tabsByIndex = Object.fromEntries(TABS.map(([key, label]) => [key, label]));
const SORT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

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

function tableCellValue(row, column) {
  return String(Array.isArray(row) ? row[column.key] ?? "" : row[column.key] ?? "");
}

function tableCellContent(row, column) {
  const value = tableCellValue(row, column);
  const digits = value.trim();
  if (column.label !== "Tracking #" || !/^[0-9]{4} [0-9]{4} [0-9]{4}$/.test(digits)) return value;
  return (
    <a
      href={`https://www.fedex.com/fedextrack/?trknbr=${digits.replaceAll(" ", "")}`}
      target="_blank"
      rel="noopener noreferrer"
      title="Track this parcel on FedEx"
    >{value}</a>
  );
}

function Table({
  columns,
  rows,
  selectable = false,
  selected = [],
  onSelectionChange,
  empty = "No records to display.",
  columnTools = false,
}) {
  const [filters, setFilters] = useState({});
  const [sort, setSort] = useState(null);
  const selection = new Set(selected);
  const visibleRows = useMemo(() => {
    const filtered = rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => !columnTools || columns.every((column) => {
        const filter = String(filters[column.key] ?? "").trim().toLocaleLowerCase("en-US");
        return !filter || tableCellValue(row, column).toLocaleLowerCase("en-US").includes(filter);
      }));
    if (!columnTools || !sort) return filtered;

    const direction = sort.direction === "asc" ? 1 : -1;
    return filtered.sort((left, right) => {
      const leftValue = tableCellValue(left.row, { key: sort.key }).trim();
      const rightValue = tableCellValue(right.row, { key: sort.key }).trim();
      if (!leftValue && rightValue) return 1;
      if (leftValue && !rightValue) return -1;
      return SORT_COLLATOR.compare(leftValue, rightValue) * direction || left.index - right.index;
    });
  }, [columnTools, columns, filters, rows, sort]);

  useEffect(() => {
    setFilters({});
    setSort(null);
  }, [rows]);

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
        columns.map((column) => tableCellValue(rows[index], column)),
      ),
    ];
    await navigator.clipboard.writeText(values.map((row) => row.join("\t")).join("\n"));
  };

  return (
    <div className="table-shell">
      {selectable && (
        <div className="table-actions">
          <button className="button button-light button-small" onClick={() => onSelectionChange?.(
            columnTools
              ? visibleRows.map(({ index }) => index)
              : rows.map((_, index) => index),
          )}>{columnTools ? "Select visible" : "Select all"}</button>
          <button className="button button-light button-small" onClick={() => onSelectionChange?.([])}>Deselect all</button>
          <button
            className="button button-light button-small"
            disabled={!selected.length}
            onClick={() => copy(selected)}
          >Copy selected</button>
          <button
            className="button button-light button-small"
            disabled={columnTools ? !visibleRows.length : !rows.length}
            onClick={() => copy(visibleRows.map(({ index }) => index))}
          >{columnTools ? "Copy visible" : "Copy all"}</button>
          {columnTools && <span className="table-count">Showing {visibleRows.length} of {rows.length}</span>}
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {selectable && <th className="select-cell">Select</th>}
              {columns.map((column) => (
                <th
                  key={column.key}
                  aria-sort={sort?.key === column.key
                    ? sort.direction === "asc" ? "ascending" : "descending"
                    : undefined}
                >
                  {columnTools ? (
                    <>
                      <button
                        type="button"
                        className="table-sort-button"
                        onClick={() => setSort((current) => current?.key === column.key
                          ? { key: column.key, direction: current.direction === "asc" ? "desc" : "asc" }
                          : { key: column.key, direction: "asc" })}
                      >
                        {column.label}
                        <span aria-hidden="true">
                          {sort?.key === column.key ? sort.direction === "asc" ? "↑" : "↓" : "↕"}
                        </span>
                      </button>
                      <input
                        type="search"
                        className="column-filter"
                        aria-label={`Filter ${column.label}`}
                        placeholder="Filter..."
                        value={filters[column.key] ?? ""}
                        onChange={(event) => setFilters((current) => ({
                          ...current,
                          [column.key]: event.target.value,
                        }))}
                      />
                    </>
                  ) : column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(({ row, index }, visibleIndex) => (
              <tr key={row.id ?? row.key ?? index}>
                {selectable && (
                  <td className="select-cell">
                    <input
                      type="checkbox"
                      aria-label={`Select row ${visibleIndex + 1}`}
                      checked={selection.has(index)}
                      onChange={(event) => setRow(index, event.target.checked)}
                    />
                  </td>
                )}
                {columns.map((column) => (
                  <td key={column.key}>{tableCellContent(row, column)}</td>
                ))}
              </tr>
            ))}
            {!visibleRows.length && (
              <tr>
                <td className="empty-cell" colSpan={columns.length + Number(selectable)}>
                  {columnTools && rows.length ? "No rows match the current filters." : empty}
                </td>
              </tr>
            )}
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
  const run = async (callback, isCurrent = () => true) => {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await callback();
      return isCurrent() ? result : undefined;
    } catch (issue) {
      if (isCurrent()) setError(issue instanceof Error ? issue.message : String(issue));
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
        <img className="brand-logo login-logo" src={coscoShippingLogo} alt="COSCO SHIPPING" />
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
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [tab, setTab] = useState("search");
  const [parties, setParties] = useState([]);
  const [rows, setRows] = useState([]);
  const [columns, setColumns] = useState([]);
  const [mailRows, setMailRows] = useState([]);
  const [invoicePoolCommentRows, setInvoicePoolCommentRows] = useState([]);
  const [invoicePoolCommentColumns, setInvoicePoolCommentColumns] = useState([]);
  const [selected, setSelected] = useState([]);
  const [cbsImportToken, setCbsImportToken] = useState("");
  const [financeEpImportToken, setFinanceEpImportToken] = useState("");
  const [invoicePoolImportToken, setInvoicePoolImportToken] = useState("");
  const action = useAction();
  const currentTab = useRef(tab);

  const loadParties = useCallback(async () => {
    const partyResult = await api("/api/parties");
    setParties(partyResult.values);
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

  // Runs before paint so the previous tab's messages and rows never flash.
  useLayoutEffect(() => {
    currentTab.current = tab;
    action.setError("");
    action.setSuccess("");
    setSelected([]);
    setRows([]);
    setColumns([]);
    setMailRows([]);
    setInvoicePoolCommentRows([]);
    setInvoicePoolCommentColumns([]);
  }, [tab]);

  const invoke = async (callback, message) => {
    // Drop results that arrive after the user has moved to another tab.
    const result = await action.run(callback, () => currentTab.current === tab);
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
          <img className="brand-logo small" src={coscoShippingLogo} alt="COSCO SHIPPING" />
          <span><strong>TNAOC</strong><small>Reimbursement</small></span>
        </a>
        <div className="topbar-right">
          <span className="secure-label"><i /> Secure workspace</span>
          <button className="button button-light button-small" onClick={signOut}>Sign out</button>
        </div>
      </header>
      <div className={`workspace ${sidebarVisible ? "" : "sidebar-hidden"}`}>
        <aside className="sidebar" id="workspace-sidebar" aria-hidden={!sidebarVisible}>
          <p className="eyebrow side-eyebrow">WORKSPACE</p>
          <nav aria-label="Workspace sections">
            {NAV_GROUPS.map((group) => (
              <div className="nav-group" key={group.id}>
                <div className="nav-group-heading">
                  <span>{group.label}</span>
                  {group.hint && <small>{group.hint}</small>}
                </div>
                {group.tabs.map(([key, label]) => (
                  <button
                    key={key}
                    className={`nav-item ${tab === key ? "active" : ""}`}
                    onClick={() => setTab(key)}
                  >
                    <span className="nav-indicator" />
                    {label}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="side-foot">
            <span className="connection-dot" /> Connected to reimbursement data
          </div>
        </aside>
        <button
          className="button button-light button-small sidebar-toggle"
          type="button"
          aria-controls="workspace-sidebar"
          aria-expanded={sidebarVisible}
          aria-label={sidebarVisible ? "Hide sidebar" : "Show sidebar"}
          title={sidebarVisible ? "Hide sidebar" : "Show sidebar"}
          onClick={() => setSidebarVisible((visible) => !visible)}
        >{sidebarVisible ? "<<" : ">>"}</button>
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
              action.setSuccess(`${result.rows.length} matching record(s) found.${result.partyAppliesToRegularOnly ? " Vendor/payee also matches Actual Payee from Invoice Relations." : ""}`);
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
          {tab === "invoiceRelations" && <InvoiceRelationsTab parties={parties} busy={action.busy} onSave={async (records) => {
            const result = await invoke(() => api("/api/invoice-relations", {
              method: "POST",
              body: JSON.stringify({ records }),
            }));
            if (result) {
              action.setSuccess(
                `${result.added} Invoice Relation pair(s) added; ${result.updated} record(s) updated; ${result.skipped} unchanged.`,
              );
              loadParties().catch(() => {});
            }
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
                const refreshed = await invoke(() => api("/api/mail?unmailed=true"));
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
          {tab === "invoicePoolComments" && <InvoicePoolCommentsTab
            busy={action.busy}
            rows={invoicePoolCommentRows}
            columns={invoicePoolCommentColumns}
            selected={selected}
            onSelected={setSelected}
            onRefresh={async () => {
              const result = await invoke(() => api("/api/invoice-pool/comments"));
              if (result) {
                setInvoicePoolCommentRows(result.records);
                setInvoicePoolCommentColumns(result.columns.map(([key, label]) => ({ key, label })));
                action.setSuccess(`${result.records.length} Invoice Pool record(s) with no reimbursement reference.`);
              }
            }}
            onSave={async (records) => {
              const result = await invoke(() => api("/api/invoice-pool/comments", {
                method: "PUT",
                body: JSON.stringify({ records }),
              }));
              if (result) {
                setSelected([]);
                const refreshed = await invoke(() => api("/api/invoice-pool/comments"));
                if (refreshed) {
                  setInvoicePoolCommentRows(refreshed.records);
                  setInvoicePoolCommentColumns(refreshed.columns.map(([key, label]) => ({ key, label })));
                  action.setSuccess(`Comments saved for ${result.count} invoice(s).`);
                }
              }
            }}
          />}
          {tab === "cbsImport" && <CbsImportTab
            busy={action.busy}
            token={cbsImportToken}
            onGenerate={async () => {
              const result = await invoke(() => api("/api/cbs/import-token", {
                method: "POST",
                body: "{}",
              }));
              if (result) {
                setCbsImportToken(result.token);
                action.setSuccess("One-time CBS import token created. It expires in 30 minutes.");
              }
            }}
          />}
          {tab === "financeEpImport" && <FinanceEPImportTab
            busy={action.busy}
            token={financeEpImportToken}
            onGenerate={async () => {
              const result = await invoke(() => api("/api/finance-ep/import-token", {
                method: "POST",
                body: "{}",
              }));
              if (result) {
                setFinanceEpImportToken(result.token);
                action.setSuccess("FinanceQueryEP import token created. It expires in 30 minutes.");
              }
            }}
          />}
          {tab === "invoicePoolImport" && <InvoicePoolImportTab
            busy={action.busy}
            token={invoicePoolImportToken}
            onGenerate={async () => {
              const result = await invoke(() => api("/api/invoice-pool/import-token", {
                method: "POST",
                body: "{}",
              }));
              if (result) {
                setInvoicePoolImportToken(result.token);
                action.setSuccess("One-time Invoice Pool import token created. It expires in 30 minutes.");
              }
            }}
          />}
        </main>
      </div>
    </div>
  );
}

function CbsImportTab({ busy, token, onGenerate }) {
  return (
    <section className="card">
      <div className="card-heading">
        <div>
          <h2>Import CBS invoices</h2>
          <p>Parse all pages in CBS, then securely upsert the rows into Neon.</p>
        </div>
        <button className="button button-primary" disabled={busy} onClick={onGenerate}>
          {busy ? "Creating token..." : "Generate one-time token"}
        </button>
      </div>
      {token && (
        <label className="field">
          <span>One-time token (expires after 30 minutes)</span>
          <input
            aria-label="One-time CBS import token"
            autoComplete="off"
            readOnly
            value={token}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
      <div className="import-rules">
        <h3>Run the CBS snippet</h3>
        <ol>
          <li>Generate a token here, then open the CBS invoice summary page.</li>
          <li>In browser DevTools, open Sources &gt; Snippets and paste the provided <code>tools/cbs-import-snippet.js</code>.</li>
          <li>Select the CBS invoice frame as the execution context and run the snippet before the token expires.</li>
          <li>Paste this token when the snippet prompts you.</li>
        </ol>
        <p>The snippet sends data only to the reimbursement API. The Neon connection string stays on the server.</p>
        <p>New UUIDs insert all visible invoice fields. Existing UUIDs update only Status, Workflow, Rejected, Update Date, procInstId, Sync Status, and PIC.</p>
      </div>
    </section>
  );
}

function FinanceEPImportTab({ busy, token, onGenerate }) {
  return (
    <section className="card">
      <div className="card-heading">
        <div>
          <h2>Import FinanceQueryEP records</h2>
          <p>Import every row returned by the current FCMS filters, across all pages.</p>
        </div>
        <button className="button button-primary" disabled={busy} onClick={onGenerate}>
          {busy ? "Creating token..." : "Generate one-time token"}
        </button>
      </div>
      {token && (
        <label className="field">
          <span>Import token (expires after 30 minutes; supports batches up to 50,000 rows)</span>
          <input
            aria-label="FinanceQueryEP import token"
            autoComplete="off"
            readOnly
            value={token}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
      <div className="import-rules">
        <h3>Run the FCMS snippet</h3>
        <ol>
          <li>Set the desired filters in FCMS Finance Query EP; the snippet imports all rows currently returned by those filters.</li>
          <li>Generate a token here, then open browser DevTools on the FCMS page.</li>
          <li>Open Sources &gt; Snippets, paste <code>tools/finance-query-ep-import-snippet.js</code>, and run it from the FCMS page. The snippet finds the Finance Query EP results frame automatically.</li>
          <li>Paste the token when prompted and confirm the row count; the snippet sends large imports in batches using this token.</li>
        </ol>
        <p>Rows match on Doc No. New rows insert FCMS fields; existing rows refresh FCMS fields while preserving Mailed Date, Tracking #, and Note.</p>
        <p>The snippet sends data to the reimbursement API. The Neon connection string stays on the server.</p>
      </div>
    </section>
  );
}

function InvoicePoolImportTab({ busy, token, onGenerate }) {
  return (
    <section className="card">
      <div className="card-heading">
        <div>
          <h2>Import Invoice Pool records</h2>
          <p>Import every row returned by the current FCMS filters, across all pages.</p>
        </div>
        <button className="button button-primary" disabled={busy} onClick={onGenerate}>
          {busy ? "Creating token..." : "Generate one-time token"}
        </button>
      </div>
      {token && (
        <label className="field">
          <span>One-time token (expires after 30 minutes)</span>
          <input
            aria-label="One-time Invoice Pool import token"
            autoComplete="off"
            readOnly
            value={token}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
      <div className="import-rules">
        <h3>Run the FCMS snippet</h3>
        <ol>
          <li>Set the desired filters in FCMS My Invoice Pool; the snippet imports all rows currently returned by those filters.</li>
          <li>Generate a token here, then open browser DevTools on the FCMS page.</li>
          <li>Open Sources &gt; Snippets, paste <code>tools/invoice-pool-import-snippet.js</code>, and run it from the FCMS page.</li>
          <li>Paste the token when prompted and confirm the row count before import.</li>
        </ol>
        <p>Rows match on Inv No# + Billing Date. Existing matching rows refresh the source fields; Detail and Invoice Image store the visible link labels.</p>
        <p>The snippet sends data to the reimbursement API. The Neon connection string stays on the server.</p>
      </div>
    </section>
  );
}

function SearchTab({ parties, busy, onSearch, onClear, rows, columns, selected, onSelected }) {
  const [amount, setAmount] = useState("");
  const [party, setParty] = useState("");
  const [invoices, setInvoices] = useState("");
  return (
    <>
      <div className="notice notice-info" role="note">
        Recommended: refresh CBS, FinanceQueryEP, and Invoice Pool in Data Preparation before checking payment status.
      </div>
      <section className="card">
        <div className="card-heading"><div><h2>Search criteria</h2><p>Search regular reimbursements and special payments.</p></div></div>
        <form className="search-form" onSubmit={(event) => { event.preventDefault(); onSearch({ amount, party, invoices }); }}>
          <label className="field"><span>Exact amount</span><input inputMode="decimal" placeholder="e.g. 1234.56" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
          <label className="field"><span>Vendor / Payee contains</span><input list="party-options" placeholder="Choose or type a name" value={party} onChange={(event) => setParty(event.target.value)} /><datalist id="party-options">{parties.map((name) => <option key={name} value={name} />)}</datalist></label>
          <label className="field field-wide"><span>Invoice number(s)</span><textarea rows="3" placeholder="One per line, or separated by commas or semicolons" value={invoices} onChange={(event) => setInvoices(event.target.value)} /></label>
          <div className="form-actions"><button className="button button-primary" disabled={busy}>Check all payments</button><button type="button" className="button button-light" onClick={() => { setAmount(""); setParty(""); setInvoices(""); onClear(); }}>Clear</button></div>
          <p className="helper-text field-wide">Vendor/payee also matches Actual Payee from Invoice Relations. On its own, it finds special payments only through Actual Payee.</p>
        </form>
      </section>
      <section className="card results-card"><div className="card-heading"><div><h2>Payment results</h2><p>{rows.length ? `${rows.length} row(s)` : "Run a search to see matching records."}</p></div></div><Table columns={columns} rows={rows} selectable selected={selected} onSelectionChange={onSelected} columnTools /></section>
    </>
  );
}

function ProcessTab({ busy, rows, columns, selected, onSelected, onRefresh }) {
  return (
    <>
      <div className="notice notice-info" role="note">
        Recommended: refresh CBS, FinanceQueryEP, and Invoice Pool in Data Preparation before reviewing in-process items.
      </div>
      <section className="card results-card">
        <div className="card-heading"><div><h2>Next actions</h2><p>Items closest to payment are listed first.</p></div><button className="button button-primary" disabled={busy} onClick={onRefresh}>Refresh In Process</button></div>
        <Table columns={columns} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Select Refresh In Process to load current items." columnTools />
      </section>
    </>
  );
}

function SpecialTab({ busy, onSave }) {
  const [form, setForm] = useState({
    amount: "", invoice: "", tax: "", employeeCount: "", approvalEmail: "",
    invoiceEmail: "", package: "", mailedDate: "", tracking: "", note: "",
  });
  const [records, setRecords] = useState([]);
  const [checked, setChecked] = useState([]);
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const add = (event) => {
    event.preventDefault();
    if (!form.amount.trim() || !form.invoice.trim()) return;
    setRecords((current) => [...current, { ...form, id: crypto.randomUUID() }]);
    setForm({
      amount: "", invoice: "", tax: "", employeeCount: "", approvalEmail: "",
      invoiceEmail: "", package: "", mailedDate: "", tracking: "", note: "",
    });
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
          <label className="field"><span>Tax <em>optional</em></span><input type="number" step="any" value={form.tax} onChange={(event) => update("tax", event.target.value)} /></label>
          <label className="field"><span>Number of Employees <em>optional</em></span><input type="number" min="0" step="1" value={form.employeeCount} onChange={(event) => update("employeeCount", event.target.value)} /></label>
          <label className="field"><span>Approval Email <em>optional</em></span><input value={form.approvalEmail} onChange={(event) => update("approvalEmail", event.target.value)} /></label>
          <label className="field"><span>Invoice Email <em>optional</em></span><input value={form.invoiceEmail} onChange={(event) => update("invoiceEmail", event.target.value)} /></label>
          <label className="field"><span>Package <em>optional</em></span><input value={form.package} onChange={(event) => update("package", event.target.value)} /></label>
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
          { key: "tax", label: "Tax" }, { key: "employeeCount", label: "Number of Employees" },
          { key: "approvalEmail", label: "Approval Email" }, { key: "invoiceEmail", label: "Invoice Email" },
          { key: "package", label: "Package" },
          { key: "mailedDate", label: "Mailed Date" }, { key: "tracking", label: "Tracking #" },
          { key: "note", label: "Note" },
        ]} rows={records} selectable selected={checked} onSelectionChange={setChecked} empty="Add one or more records to the batch." />
      </section>
    </>
  );
}

function InvoiceRelationsTab({ parties, busy, onSave }) {
  const [form, setForm] = useState({ selfMadeInvoice: "", actualInvoice: "", actualPayee: "" });
  const [formError, setFormError] = useState("");
  const [records, setRecords] = useState([]);
  const [checked, setChecked] = useState([]);
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const add = (event) => {
    event.preventDefault();
    if (!form.actualInvoice.trim() || (!form.selfMadeInvoice.trim() && !form.actualPayee.trim())) {
      setFormError("Enter Actual Invoice#, plus Self-Made Invoice#, Actual Payee, or both.");
      return;
    }
    setFormError("");
    setRecords((current) => [...current, { ...form, id: crypto.randomUUID() }]);
    setForm({ selfMadeInvoice: "", actualInvoice: "", actualPayee: "" });
  };
  const save = async () => {
    const result = await onSave(records);
    if (result) {
      setRecords([]);
      setChecked([]);
    }
  };
  return (
    <>
      <section className="card">
        <div className="card-heading">
          <div>
            <h2>Add invoice relationship</h2>
            <p>Link an actual invoice number to a self-made invoice number, an actual payee, or both.</p>
          </div>
        </div>
        <form className="search-form" onSubmit={add}>
          <label className="field">
            <span>Self-Made Invoice# <em>optional with a payee</em></span>
            <input maxLength={500} value={form.selfMadeInvoice} onChange={(event) => update("selfMadeInvoice", event.target.value)} />
          </label>
          <label className="field">
            <span>Actual Invoice#</span>
            <input required maxLength={500} value={form.actualInvoice} onChange={(event) => update("actualInvoice", event.target.value)} />
          </label>
          <label className="field">
            <span>Actual Payee <em>optional with a self-made invoice</em></span>
            <input list="relation-payee-options" maxLength={500} value={form.actualPayee} onChange={(event) => update("actualPayee", event.target.value)} />
            <datalist id="relation-payee-options">{parties.map((name) => <option key={name} value={name} />)}</datalist>
          </label>
          {formError && <div className="notice notice-error field-wide" role="alert">{formError}</div>}
          <div className="form-actions">
            <button className="button button-light">Add to batch</button>
          </div>
        </form>
        <p className="helper-text">Each Actual Invoice# has one record. Saving it again can add a missing Self-Made Invoice# or change the Actual Payee.</p>
      </section>
      <section className="card results-card">
        <div className="card-heading">
          <div><h2>Unsaved batch</h2><p>{records.length} relationship(s) queued.</p></div>
          <div className="button-row">
            <button className="button button-light" disabled={!checked.length} onClick={() => {
              setRecords(records.filter((_, index) => !checked.includes(index)));
              setChecked([]);
            }}>Remove selected</button>
            <button className="button button-light" disabled={!records.length} onClick={() => {
              setRecords([]);
              setChecked([]);
            }}>Clear batch</button>
            <button className="button button-primary" disabled={busy || !records.length} onClick={save}>Save batch</button>
          </div>
        </div>
        <Table
          columns={[
            { key: "selfMadeInvoice", label: "Self-Made Invoice#" },
            { key: "actualInvoice", label: "Actual Invoice#" },
            { key: "actualPayee", label: "Actual Payee" },
          ]}
          rows={records}
          selectable
          selected={checked}
          onSelectionChange={setChecked}
          empty="Add one or more invoice pairs to the batch."
        />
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
      <Table columns={MAIL_COLUMNS.map(([key, label]) => ({ key, label }))} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Refresh the list to load unmailed records." columnTools />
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
      <Table columns={MAIL_COLUMNS.map(([key, label]) => ({ key, label }))} rows={rows} selectable selected={selected} onSelectionChange={onSelected} empty="Refresh the list to load delivery records." columnTools />
      <div className="note-editor">
        <label className="field"><span>Delivery note {current ? `— ${current.invoice || current.key}` : "— select exactly one record"}</span><textarea rows="3" disabled={!current} value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <button className="button button-primary" disabled={busy || !current} onClick={() => onSave({ table: current.table, key: current.key }, note)}>Save note</button>
      </div>
    </section>
  );
}

function InvoicePoolCommentsTab({ busy, rows, columns, selected, onSelected, onRefresh, onSave }) {
  const [comments, setComments] = useState("");
  const selectedRows = selected.map((index) => rows[index]).filter(Boolean);
  const selectedComments = selectedRows.length &&
    selectedRows.every((row) => row.comments === selectedRows[0].comments)
    ? selectedRows[0].comments
    : "";
  const selectionKey = selected.join(",");
  useEffect(() => setComments(selectedComments), [selectionKey, selectedComments]);
  return (
    <section className="card results-card">
      <div className="card-heading">
        <div><h2>Invoice Pool records without a reimbursement reference</h2><p>Comments are loaded from Special Payment when an invoice matches; otherwise they come from the Invoice Pool comments table.</p></div>
        <button className="button button-primary" disabled={busy} onClick={onRefresh}>Refresh records</button>
      </div>
      <Table
        columns={columns}
        rows={rows}
        selectable
        selected={selected}
        onSelectionChange={onSelected}
        empty="Refresh the list to load Invoice Pool records."
        columnTools
      />
      <div className="note-editor">
        <label className="field">
          <span>Comments {selectedRows.length ? `— ${selectedRows.length} record(s) selected` : "— select one or more records"}</span>
          <textarea rows="3" disabled={!selectedRows.length} value={comments} onChange={(event) => setComments(event.target.value)} />
        </label>
        <button
          className="button button-primary"
          disabled={busy || !selectedRows.length}
          onClick={() => onSave(selectedRows.map((row) => ({ invoice: row.invoice, comments })))}
        >Save comments</button>
      </div>
      <p className="helper-text">Saving applies the text to every selected invoice. It updates Special Payment&apos;s Note when that invoice exists there; otherwise it creates or updates the Invoice Pool comment. Existing comments can be replaced or cleared.</p>
    </section>
  );
}

export default App;

createRoot(document.getElementById("root")).render(<App />);