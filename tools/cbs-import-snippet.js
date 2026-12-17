(async () => {
  const apiOrigin = "https://tnaoc.netlify.app";
  const headerToColumn = new Map([
    ["Invoice No.", "Invoice No"],
    ["Vendor", "Vendor"],
    ["Invoice Type", "Invoice Type"],
    ["SapId", "SapId"],
    ["Issue Date", "Issue Date"],
    ["Due Date", "Due Date"],
    ["Tax Date", "Tax Date"],
    ["Net Amt.", "Net Amt"],
    ["Tax Amt.", "Tax Amt"],
    ["Total Amt.", "Total Amt"],
    ["Currency", "Currency"],
    ["Local Net Amt.", "Local Net Amt"],
    ["Local Tax Amt.", "Local Tax Amt"],
    ["Local Total Amt.", "Local Total Amt"],
    ["Disb. invoice", "Disb invoice"],
    ["BL No.", "BL No"],
    ["Shipowner", "Shipowner"],
    ["JO", "JO"],
    ["JO Amount", "JO Amount"],
    ["Local Amount", "Local Amount"],
    ["Activity date", "Activity date"],
    ["Status", "Status"],
    ["Workflow", "Workflow"],
    ["Rejected?", "Rejected"],
    ["Data Source", "Data Source"],
    ["E-Invoice", "E-Invoice"],
    ["E-mail Send Status", "E-mail Send Status"],
    ["Sync Status", "Sync Status"],
    ["P.I.C", "PIC"],
    ["Remark", "Remark"],
    ["Creator", "Creator"],
    ["Create Date", "Create Date"],
    ["Update Date", "Update Date"],
    ["UUID", "UUID"],
    ["procInstId", "procInstId"],
  ]);
  const requiredColumns = [...headerToColumn.values()];
  const normalizedHeader = (element) => element.innerText
    .replace(/:\s*activate to sort column.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();

  function findGridDocument(rootDocument) {
    const visited = new Set();
    const pending = [rootDocument];
    while (pending.length) {
      const current = pending.shift();
      if (!current || visited.has(current)) continue;
      visited.add(current);
      if ([...current.querySelectorAll('[role="grid"]')].some((grid) => {
        const rows = [...grid.querySelectorAll('[role="row"]')];
        return rows.some((row) =>
          [...row.querySelectorAll('[role="columnheader"]')]
            .some((cell) => normalizedHeader(cell) === "UUID"),
        );
      })) {
        return current;
      }
      for (const frame of current.querySelectorAll("iframe")) {
        try {
          if (frame.contentDocument) pending.push(frame.contentDocument);
        } catch {
          // Ignore frames that are not same-origin with the CBS page.
        }
      }
    }
    throw new Error(
      "Could not find the CBS invoice grid. Select the invoice frame and run the snippet there.",
    );
  }

  let gridDocument = findGridDocument(document);

  function readGrid() {
    gridDocument = findGridDocument(document);
    const grids = [...gridDocument.querySelectorAll('[role="grid"]')];
    for (const grid of grids) {
      const rows = [...grid.querySelectorAll('[role="row"]')];
      const headerRow = rows.find((row) =>
        [...row.querySelectorAll('[role="columnheader"]')].some((cell) => normalizedHeader(cell) === "UUID"),
      );
      const dataRows = rows.filter((row) => row.querySelector('[role="gridcell"]'));
      if (!headerRow || !dataRows.length) continue;

      const headers = [...headerRow.querySelectorAll('[role="columnheader"]')].map(normalizedHeader);
      const mappedHeaders = headers.map((header) => headerToColumn.get(header) ?? null);
      for (const column of requiredColumns) {
        if (!mappedHeaders.includes(column)) throw new Error(`CBS table is missing the "${column}" column.`);
      }

      const records = [];
      for (const row of dataRows) {
        const cells = [...row.querySelectorAll('[role="gridcell"]')];
        if (cells.length !== headers.length) {
          throw new Error(`CBS row has ${cells.length} cells; expected ${headers.length}. Stop without importing.`);
        }
        const record = {};
        cells.forEach((cell, index) => {
          const column = mappedHeaders[index];
          if (column) record[column] = cell.innerText.trim() || null;
        });
        if (record.UUID) records.push(record);
      }
      return records;
    }
    throw new Error("Could not find the CBS invoice grid. Select the invoice frame and run the snippet there.");
  }

  function activePage() {
    const active = gridDocument.querySelector(
      '.ui-paginator-page.ui-state-active, [aria-current="page"]',
    );
    return active?.innerText.trim() ?? "";
  }

  function pageKey(records) {
    return `${activePage()}|${records.map((record) => record.UUID).join(",")}`;
  }

  function findNextPage() {
    return [...gridDocument.querySelectorAll('a, button, [role="button"]')].find((element) => {
      const label = [
        element.getAttribute("aria-label"),
        element.getAttribute("title"),
        element.innerText,
        element.className,
      ].filter(Boolean).join(" ").toLowerCase();
      return /next page|ui-paginator-next/.test(label);
    });
  }

  function isDisabled(element) {
    return element.disabled ||
      element.getAttribute("aria-disabled") === "true" ||
      /\b(ui-state-disabled|disabled)\b/.test(String(element.className));
  }

  async function waitForPageChange(previousKey) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      try {
        if (pageKey(readGrid()) !== previousKey) return true;
      } catch {
        // The CBS grid may be between Ajax updates.
      }
    }
    return false;
  }

  try {
    const byUUID = new Map();
    const seenPages = new Set();
    let pagesRead = 0;
    while (true) {
      const records = readGrid();
      if (!records.length) throw new Error("No invoice rows with UUIDs were found on the current page.");
      const key = pageKey(records);
      if (seenPages.has(key)) throw new Error("CBS pagination returned a page twice; stopped before importing.");
      seenPages.add(key);
      pagesRead += 1;

      for (const record of records) {
        const previous = byUUID.get(record.UUID);
        if (previous && JSON.stringify(previous) !== JSON.stringify(record)) {
          throw new Error(`CBS returned conflicting rows for UUID ${record.UUID}; stopped before importing.`);
        }
        byUUID.set(record.UUID, record);
      }

      const next = findNextPage();
      if (!next || isDisabled(next)) break;
      next.click();
      if (!await waitForPageChange(key)) {
        throw new Error("CBS did not advance to the next page within 15 seconds; stopped before importing.");
      }
    }

    const records = [...byUUID.values()];
    if (records.length > 5000) {
      throw new Error(`Found ${records.length} rows; the import API limit is 5,000 rows per run.`);
    }
    const payload = JSON.stringify({ records });
    if (new Blob([payload]).size > 4_500_000) {
      throw new Error("The collected data is too large for one secure request; no rows were imported.");
    }

    const token = prompt("Paste the one-time token from the Import CBS Data tab:");
    if (!token?.trim()) return;
    if (!confirm(`Import ${records.length} CBS invoice row(s)? Existing UUIDs will update only the seven configured fields.`)) {
      return;
    }

    console.info(`CBS import: collected ${records.length} unique rows from ${pagesRead} page(s).`);
    const response = await fetch(`${apiOrigin}/api/cbs/import`, {
      method: "POST",
      mode: "cors",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token.trim()}`,
      },
      body: payload,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `CBS import failed (${response.status}).`);
    alert(`CBS import complete: ${result.count} row(s) inserted or updated.`);
  } catch (error) {
    alert(`CBS import stopped: ${error instanceof Error ? error.message : String(error)}`);
  }
})();
