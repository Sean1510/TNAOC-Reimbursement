import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  try {
    const envText = await readFile(new URL("../.env", import.meta.url), "utf8");
    for (const line of envText.split(/\r?\n/)) {
      const match = /^\s*([^#=\s]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (match && !process.env[match[1]]) {
        process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

if (!process.env.DATABASE_URL) {
  throw new Error("Set DATABASE_URL before applying the reimbursement schema.");
}

const schema = await readFile(
  fileURLToPath(new URL("../db/schema.sql", import.meta.url)),
  "utf8",
);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  await pool.query(schema);
  console.log("Reimbursement tables and indexes are ready.");
} finally {
  await pool.end();
}
