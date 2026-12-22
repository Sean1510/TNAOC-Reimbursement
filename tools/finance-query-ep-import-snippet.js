(async () => {
  const apiOrigin = "https://tnaoc.netlify.app";
  const indexToColumn = new Map([
    ["account_number", "Voucher Number"],
    ["exp_requisition_number", "Doc No"],
    ["type_description", "Exp Report Type"],
    ["requesition_date", "Date"],
    ["pay_expire_day", "Payment due date"],
    ["currency_name", "Currency"],
    ["exp_payment_method", "Payment Method"],
    ["quarter_num", "Amount"],
    ["quarter_num_fun", "Functional Amount"],
    ["employee_name", "App"],
    ["payee_name", "Payee"],
    ["payee_category_name", "Partner Type"],
    ["requisition_status", "Status"],
    ["sr_status_desc", "SR Status"],
    ["full_elec_flag_desc", "Full Electron"],
    ["audit_date", "Audit Date"],
    ["reversed_flag_name", "Reversed Flag"],
    ["reversed_number", "Source Assign"],
    ["paymented_samount", "Paid Amt"],
    ["payment_status_desc", "Payment Status"],
    ["description", "Description"],
    ["error_message", "Error Message"],
    ["expense_journal_number", "Expense Journal Number"],
    ["journal_date", "Journal Date"],
  ]);
  const requiredIndexes = [...indexToColumn.keys()];

  function findGridDocument(rootDocument) {
    const visited = new Set();
    const pending = [rootDocument];
    while (pending.length) {
      const current = pending.shift();
      if (!current || visited.has(current)) continue;
      visited.add(current);
      const hasResultsGrid = [...current.querySelectorAll('table[atype="grid.ubt"]')].some((table) => {
        const headers = [...(table.rows[0]?.cells ?? [])]
          .map((cell) => cell.getAttribute("dataindex"));
        return requiredIndexes.every((index) => headers.includes(index));
      });
      if (hasResultsGrid) return current;
      for (const frame of current.querySelectorAll("iframe")) {
        try {
          if (frame.contentDocument) pending.push(frame.contentDocument);
        } catch {
          // Ignore frames that are not same-origin with the FCMS page.
        }
      }
    }
    throw new Error(
      "Could not find the Finance Query EP results grid in this FCMS page or its same-origin frames. Open the Finance Query EP results, then rerun the snippet.",
    );
  }

  function findGrid() {
    const gridDocument = findGridDocument(document);
    const table = [...gridDocument.querySelectorAll('table[atype="grid.ubt"]')].find((candidate) => {
      const headers = [...(candidate.rows[0]?.cells ?? [])]
        .map((cell) => cell.getAttribute("dataindex"));
      return requiredIndexes.every((index) => headers.includes(index));
    });
    if (!table) throw new Error("Finance Query EP grid disappeared while reading the page.");

    const headerCells = [...table.rows[0].cells];
    const indexes = headerCells.map((cell) => cell.getAttribute("dataindex"));
    const mappedColumns = indexes.map((index) => indexToColumn.get(index) ?? null);
    if (mappedColumns.filter(Boolean).length !== requiredIndexes.length) {
      throw new Error("FCMS grid columns do not match the FinanceQueryEP import mapping.");
    }
    const rows = [...table.rows].slice(1).filter((row) => row.cells.length === indexes.length);
    const records = [];
    for (const row of rows) {
      const record = {};
      [...row.cells].forEach((cell, index) => {
        const column = mappedColumns[index];
        if (column) record[column] = cell.innerText.replace(/\s+/g, " ").trim() || null;
      });
      if (record["Doc No"]) records.push(record);
    }
    const rowPrefix = [...table.rows].slice(1).find((row) => row.id)?.id;
    const gridId = rowPrefix ? /^(grid_[^-]+)-[a-z]+-/.exec(rowPrefix)?.[1] : null;
    if (!gridId) throw new Error("Could not identify the FCMS results paginator.");
    const navbar = gridDocument.getElementById(`${gridId}_navbar`);
    if (!navbar) throw new Error("Could not find the FCMS results paginator.");
    return { records, navbar };
  }

  function pageKey(grid) {
    return `${grid.navbar.innerText}|${grid.records.map((record) => record["Doc No"]).join(",")}`;
  }

  function docNumbersKey(grid) {
    return grid.records.map((record) => record["Doc No"]).join(",");
  }

  function pagePosition(grid) {
    const pageField = [...grid.navbar.querySelectorAll("input")]
      .find((input) => /\bitem-numberField\b/.test(String(input.className)));
    const currentPage = Number.parseInt(pageField?.value ?? "", 10);
    const pageCount = /\bof\s+(\d+)\s+Page\b/i.exec(
      grid.navbar.innerText.replace(/\s+/g, " "),
    );
    const totalPages = Number.parseInt(pageCount?.[1] ?? "", 10);
    if (!Number.isInteger(currentPage) || !Number.isInteger(totalPages) || totalPages < 1) {
      throw new Error("Could not read the current/total page numbers from the FCMS paginator.");
    }
    if (currentPage > totalPages) {
      throw new Error("The FCMS current page exceeds the reported page count.");
    }
    return { currentPage, totalPages };
  }

  function nextPageButton(grid) {
    return grid.navbar.querySelector('button[title="Next Page"]');
  }

  async function waitForPageChange(expectedPage, previousDocNumbers) {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      try {
        const grid = findGrid();
        if (pagePosition(grid).currentPage === expectedPage &&
          docNumbersKey(grid) !== previousDocNumbers) {
          return grid;
        }
      } catch {
        // The results grid may be refreshing.
      }
    }
    return null;
  }

  let importedRows = 0;
  try {
    const byDocNo = new Map();
    const seenPages = new Set();
    let pagesRead = 0;
    let grid = findGrid();
    let position = pagePosition(grid);
    if (position.currentPage > 1) {
      const firstPage = grid.navbar.querySelector('button[title="First Page"]');
      if (!firstPage) throw new Error("Could not find the FCMS First Page button.");
      const previousDocNumbers = docNumbersKey(grid);
      firstPage.click();
      grid = await waitForPageChange(1, previousDocNumbers);
      if (!grid) {
        throw new Error("FCMS did not return to the first page within 45 seconds; stopped before importing.");
      }
      position = pagePosition(grid);
    }

    while (true) {
      position = pagePosition(grid);
      if (position.currentPage !== pagesRead + 1) {
        throw new Error(`FCMS is on page ${position.currentPage}, but page ${pagesRead + 1} was expected.`);
      }
      if (!grid.records.length) {
        throw new Error("No Finance Query EP rows were found. Check the FCMS search filters.");
      }
      const key = pageKey(grid);
      if (seenPages.has(key)) {
        throw new Error("FCMS pagination returned a page twice; stopped before importing.");
      }
      seenPages.add(key);
      pagesRead += 1;

      for (const record of grid.records) {
        const docNo = record["Doc No"];
        const previous = byDocNo.get(docNo);
        if (previous && JSON.stringify(previous) !== JSON.stringify(record)) {
          throw new Error(`FCMS returned conflicting rows for Doc No ${docNo}; stopped before importing.`);
        }
        byDocNo.set(docNo, record);
      }

      if (pagesRead === 1 || pagesRead % 5 === 0 || position.currentPage === position.totalPages) {
        console.info(
          `Reading FCMS page ${position.currentPage}/${position.totalPages}: ${byDocNo.size} unique row(s) collected.`,
        );
      }

      if (position.currentPage >= position.totalPages) break;
      const next = nextPageButton(grid);
      if (!next) throw new Error("Could not find the FCMS Next Page button.");
      const previousDocNumbers = docNumbersKey(grid);
      next.click();
      grid = await waitForPageChange(position.currentPage + 1, previousDocNumbers);
      if (!grid) {
        throw new Error(
          `FCMS did not load page ${position.currentPage + 1} within 45 seconds; stopped before importing.`,
        );
      }
    }

    const records = [...byDocNo.values()];
    if (records.length > 50000) {
      throw new Error(`Found ${records.length} rows; the import token limit is 50,000 rows per run.`);
    }

    const token = prompt("Paste the FinanceQueryEP import token from the reimbursement workspace:");
    if (!token?.trim()) return;
    if (!confirm(
      `Import ${records.length} FinanceQueryEP row(s) from ${pagesRead} page(s)? ` +
      "The rows will be sent in batches. Existing Doc No rows will refresh FCMS fields; Mailed Date, Tracking #, and Note are preserved.",
    )) {
      return;
    }

    console.info(`FinanceQueryEP import: collected ${records.length} unique rows from ${pagesRead} page(s).`);
    const batchSize = 1000;
    for (let offset = 0; offset < records.length; offset += batchSize) {
      const batch = records.slice(offset, offset + batchSize);
      const finalBatch = offset + batch.length === records.length;
      const payload = JSON.stringify({ records: batch, finalBatch });
      if (new Blob([payload]).size > 4_500_000) {
        throw new Error(`Batch ${Math.floor(offset / batchSize) + 1} is too large for one secure request.`);
      }

      const response = await fetch(`${apiOrigin}/api/finance-ep/import`, {
        method: "POST",
        mode: "cors",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token.trim()}`,
        },
        body: payload,
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || `FinanceQueryEP import failed (${response.status}).`);
      }
      if (result.count !== batch.length) {
        throw new Error(`Batch ${Math.floor(offset / batchSize) + 1} reported an unexpected imported row count.`);
      }
      importedRows += result.count;
      console.info(
        `FinanceQueryEP import progress: ${importedRows}/${records.length} row(s) confirmed.`,
      );
    }
    alert(`FinanceQueryEP import complete: ${importedRows} row(s) inserted or updated.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const progress = importedRows
      ? ` ${importedRows} row(s) were confirmed in earlier batches; you can safely rerun the import because Doc No values are upserted.`
      : "";
    alert(`FinanceQueryEP import stopped: ${message}${progress}`);
  }
})();
