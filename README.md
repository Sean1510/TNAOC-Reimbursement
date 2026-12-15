# TNAOC Reimbursement Web App

A browser-based reimbursement workspace backed by the existing Neon PostgreSQL database. The React app calls Netlify Functions; database credentials remain server-side and are never sent to the browser.

## Features

- Search payment records by invoice, amount, or vendor/payee.
- Review regular and special payments by next action.
- Look up InvoicePool and self-made invoice relations.
- Query approved QueryEP records by payee and paid status.
- Add special payments, update mailing details, and edit delivery notes.
- Sign in with an HTTP-only session cookie and same-origin protected writes.

## Local development

Requirements: Node.js 22 and npm.

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL`, `APP_ACCESS_PASSWORD` (at least 16 characters), and `SESSION_SECRET` (at least 32 characters) in `.env`.
3. Install dependencies with `npm install`.
4. Apply the reimbursement tables and indexes to the Neon database with `npm run db:migrate`. This migration only creates missing tables and indexes; it does not delete or overwrite existing data.
5. Run `npm run netlify:dev` and open the local URL printed by Netlify. Sign in with `APP_ACCESS_PASSWORD`.

`npm run dev` starts only the Vite frontend; API requests require Netlify Functions. Run `npm test` for domain tests and `npm run build` to create the production frontend in `dist`.

## Data ingestion

CBS and MAS spreadsheet parsing and `Add_Or_Update` ingestion are intentionally deferred. The current web workflows query and update the reimbursement tables in Neon; those tables must be populated before the lookups can return results. `Invoice Relation` and `Special Payment` tables are also created by the migration. Special payments can be entered in the app. Populate `Invoice Relation` in Neon to enable self-made invoice lookup.

## Deploy to Netlify

1. Push this repository to GitHub and create a Netlify site linked to it.
2. In the Netlify site settings, configure the environment variables `DATABASE_URL`, `APP_ACCESS_PASSWORD`, and `SESSION_SECRET` for the deploy context.
3. Before first use, run `npm run db:migrate` locally against the production `DATABASE_URL` or apply `db/schema.sql` in the Neon SQL Editor. The app expects the reimbursement records to be populated in Neon; CBS and MAS parsing is deferred.
4. Deploy with the configured build command `npm run build`, publish directory `dist`, and functions directory `netlify/functions` (these are set in `netlify.toml`).
5. Use HTTPS for the deployed site. The API sets an HTTP-only, same-site session cookie and uses same-origin checks for writes.

Never commit `.env` or database credentials. A Neon connection string that has previously been shared in chat should be rotated in Neon before deployment.
