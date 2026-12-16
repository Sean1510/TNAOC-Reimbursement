(async () => {
  const apiOrigin = "https://tnaoc.netlify.app";
  const indexToColumns = new Map([
    ["invoice_code", ["Inv Code"]],
    ["invoice_number", ["Inv No#"]],
    ["detail", ["Detail"]],
    ["image", ["Invoice Image"]],
    ["foreign_category_name", ["Invoice Category"]],
    ["vim_category_name", ["VIM Invoice Category"]],
    ["currency_name", ["Currency Code"]],
    ["vender_name", ["Vender", "Vender1"]],
    ["whd_free_amount", ["Vhd Free Amt"]],
    ["amount", ["Billing Amount"]],
    ["reference_status_name", ["Reference Status"]],
    ["exp_report_number", ["Ref Reim No#"]],
    ["invoice_date", ["Billing Date"]],
    ["deadline", ["Deadline"]],
    ["vat_date", ["Vat Date"]],
    ["business_place_name", ["Business Place"]],
    ["tin_code", ["TIN Code"]],
    ["name", ["Inv# Operator"]],
  ]);
  const requiredIndexes = [...indexToColumns.keys()];

  function hasInvoicePoolHeaders(table) {
    const indexes = [...(table.rows[0]?.cells ?? [])]
      .map((cell) => cell.getAttribute("dataindex"));
    return requiredIndexes.every((index) => {
      const expectedCount = indexToColumns.get(index).length;
      return indexes.filter((candidate) => candidate === index).length === expectedCount;
    });
  }

  function findGridDocument(rootDocument) {
    const visited = new Set();
    const pending = [rootDocument];
    while (pending.length) {
      const current = pending.shift();
      if (!current || visited.has(current)) continue;
      visited.add(current);
      if ([...current.querySelectorAll('table[atype="grid.ubt"]')].some(hasInvoicePoolHeaders)) {
        return current;
      }
      for (const frame of current.querySelectorAll("iframe")) {
        try {
          if (frame.contentDocument) pending.push(frame.contentDocument);
        } catch {
          // Ignore frames that are not same-origin with the FCMS page.
        }
      }
    }
    throw new Error(
      "Could not find the Invoice Pool results grid in this FCMS page or its same-origin frames. Open My Invoice Pool, then rerun the snippet.",
    );
  }

  function findGrid() {
    const gridDocument = findGridDocument(document);
    const table = [...gridDocument.querySelectorAll('table[atype="grid.ubt"]')]
      .find(hasInvoicePoolHeaders);
    if (!table) throw new Error("Invoice Pool grid disappeared while reading the page.");

    const indexes = [...table.rows[0].cells]
      .map((cell) => cell.getAttribute("dataindex"));
    const indexCounts = new Map();
    const mappedColumns = indexes.map((index) => {
      const columns = indexToColumns.get(index);
      if (!columns) return null;
      const occurrence = indexCounts.get(index) ?? 0;
      indexCounts.set(index, occurrence + 1);
      return columns[occurrence] ?? null;
    });
    if (mappedColumns.filter(Boolean).length !== 19) {
      throw new Error("FCMS Invoice Pool columns do not match the import mapping.");
    }

    const rows = [...table.rows].slice(1).filter((row) => row.cells.length === indexes.length);
    const records = [];
    for (const row of rows) {
      const record = {};
      [...row.cells].forEach((cell, index) => {
        const column = mappedColumns[index];
        if (column) record[column] = cell.innerText.replace(/\s+/g, " ").trim() || null;
      });
      if (record["Inv No#"]) records.push(record);
    }

    const rowId = [...table.rows].slice(1).find((row) => row.id)?.id;
    const gridId = rowId ? /^(.+?)-[a-z]+-/.exec(rowId)?.[1] : null;
    if (!gridId) throw new Error("Could not identify the FCMS Invoice Pool paginator.");
    const navbar = gridDocument.getElementById(`${gridId}_navbar`);
    if (!navbar) throw new Error("Could not find the FCMS Invoice Pool paginator.");
    return { records, navbar };
  }

  function invoiceKeysKey(grid) {
    return grid.records
      .map((record) => `${record["Inv No#"]}\u0000${record["Billing Date"]}`)
      .join(",");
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
      throw new Error("Could not read the current/total page numbers from the FCMS Invoice Pool paginator.");
    }
    if (currentPage > totalPages) throw new Error("The FCMS current page exceeds the reported page count.");
    return { currentPage, totalPages };
  }

  async function waitForPageChange(expectedPage, previousInvoiceNumbers) {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      try {
        const grid = findGrid();
        if (pagePosition(grid).currentPage === expectedPage &&
          invoiceKeysKey(grid) !== previousInvoiceNumbers) {
          return grid;
        }
      } catch {
        // The results grid may be refreshing.
      }
    }
    return null;
  }

  try {
    const byInvoiceKey = new Map();
    const seenPages = new Set();
    let pagesRead = 0;
    let grid = findGrid();
    let position = pagePosition(grid);
    if (position.currentPage > 1) {
      const firstPage = grid.navbar.querySelector('button[title="First Page"]');
      if (!firstPage) throw new Error("Could not find the FCMS Invoice Pool First Page button.");
      const previousInvoiceNumbers = invoiceKeysKey(grid);
      firstPage.click();
      grid = await waitForPageChange(1, previousInvoiceNumbers);
      if (!grid) {
        throw new Error("FCMS Invoice Pool did not return to the first page within 45 seconds.");
      }
    }

    while (true) {
      position = pagePosition(grid);
      if (position.currentPage !== pagesRead + 1) {
        throw new Error(`FCMS Invoice Pool is on page ${position.currentPage}, but page ${pagesRead + 1} was expected.`);
      }
      if (!grid.records.length) {
        throw new Error("No Invoice Pool rows were found. Check the FCMS search filters.");
      }
      const key = `${grid.navbar.innerText}|${invoiceKeysKey(grid)}`;
      if (seenPages.has(key)) {
        throw new Error("FCMS Invoice Pool pagination returned a page twice; stopped before importing.");
      }
      seenPages.add(key);
      pagesRead += 1;

      for (const record of grid.records) {
        const invoiceNumber = record["Inv No#"];
        const billingDate = record["Billing Date"];
        if (!billingDate) {
          throw new Error(`Inv No# ${invoiceNumber} has no Billing Date; stopped before importing.`);
        }
        const invoiceKey = `${invoiceNumber}\u0000${billingDate}`;
        const previous = byInvoiceKey.get(invoiceKey);
        if (previous && JSON.stringify(previous) !== JSON.stringify(record)) {
          throw new Error(
            `FCMS returned conflicting rows for Inv No# ${invoiceNumber} and Billing Date ${billingDate}; stopped before importing.`,
          );
        }
        byInvoiceKey.set(invoiceKey, record);
      }

      if (pagesRead === 1 || pagesRead % 5 === 0 || position.currentPage === position.totalPages) {
        console.info(
          `Reading Invoice Pool page ${position.currentPage}/${position.totalPages}: ${byInvoiceKey.size} unique row(s) collected.`,
        );
      }

      if (position.currentPage >= position.totalPages) break;
      const next = grid.navbar.querySelector('button[title="Next Page"]');
      if (!next) throw new Error("Could not find the FCMS Invoice Pool Next Page button.");
      const previousInvoiceNumbers = invoiceKeysKey(grid);
      next.click();
      grid = await waitForPageChange(position.currentPage + 1, previousInvoiceNumbers);
      if (!grid) {
        throw new Error(
          `FCMS Invoice Pool did not load page ${position.currentPage + 1} within 45 seconds; stopped before importing.`,
        );
      }
    }

    const records = [...byInvoiceKey.values()];
    if (records.length > 10000) {
      throw new Error(`Found ${records.length} rows; the import API limit is 10,000 rows per run.`);
    }
    const payload = JSON.stringify({ records });
    if (new Blob([payload]).size > 4_500_000) {
      throw new Error("The collected data is too large for one secure request; no rows were imported.");
    }

    const token = prompt("Paste the one-time Invoice Pool import token from the reimbursement workspace:");
    if (!token?.trim()) return;
    if (!confirm(
      `Import ${records.length} Invoice Pool row(s) from ${pagesRead} page(s)? ` +
      "Rows match on Inv No# + Billing Date; existing keys will refresh FCMS fields.",
    )) {
      return;
    }

    console.info(`Invoice Pool import: collected ${records.length} unique keys from ${pagesRead} page(s).`);
    const response = await fetch(`${apiOrigin}/api/invoice-pool/import`, {
      method: "POST",
      mode: "cors",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token.trim()}`,
      },
      body: payload,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Invoice Pool import failed (${response.status}).`);
    alert(`Invoice Pool import complete: ${result.count} row(s) inserted or updated.`);
  } catch (error) {
    alert(`Invoice Pool import stopped: ${error instanceof Error ? error.message : String(error)}`);
  }
})();
