# BizLedger

A small profit-and-loss app for businesses. Every user signs up with their own account and sees only their own books. A super admin account can see and manage everyone.

**Stack:** static frontend (`public/`) + one Vercel serverless function (`api/index.js`) + Neon Postgres. No build step.

## Features
- Sign up / sign in (bcrypt-hashed passwords, httpOnly session cookie)
- Income and expense tracking with categories, notes and dates
- Dashboard: income, expenses, net profit or loss, margin, income-vs-expenses chart, spending breakdown
- Period filters, search, CSV export, multi-currency display, light/dark theme, mobile friendly
- **Super admin console:** all accounts with their totals, view any account's ledger, suspend/reactivate, delete

## Deploy to Vercel (about 5 minutes)

1. **Put the project on GitHub** (unzip, then `git init`, commit, push). Or use the Vercel CLI: `npm i -g vercel` then `vercel` in this folder.
2. **Import it in Vercel** (Add New -> Project). Leave the framework as "Other"; no build command or output directory is needed.
3. **Add the database:** in your Vercel project go to **Storage -> Create Database -> Neon (Postgres)**. Connect it to the project. This adds `DATABASE_URL` automatically.
4. **Add environment variables** (Settings -> Environment Variables):
   | Name | Value |
   |---|---|
   | `JWT_SECRET` | a long random string, e.g. output of `openssl rand -hex 32` |
   | `SUPERADMIN_EMAIL` | the email you'll use as super admin |
   | `SUPERADMIN_PASSWORD` | a strong password (12+ characters) |
5. **Deploy** (or redeploy if the first deploy ran before the variables existed).
6. Open the site and **sign in with the super admin email and password**. An "Admin" tab appears. Tables are created automatically on the first request.

## Security notes
- Passwords are hashed with bcrypt; sessions are signed JWTs in `HttpOnly`, `Secure`, `SameSite=Strict` cookies (7 days).
- Every database query is parameterised; every data query is scoped to the signed-in user's id.
- Login is throttled (8 failed attempts per email per 15 minutes). Suspended accounts are locked out immediately.
- Security headers + a strict Content-Security-Policy are set in `vercel.json`.
- Registration can never create an admin; the super admin comes only from the environment variables.
- Keep `JWT_SECRET` and `SUPERADMIN_PASSWORD` private, and never commit a `.env` file.

## Run locally
```bash
npm install
cp .env.example .env.local   # fill in the values
npx vercel dev
```

## Project layout
```
api/index.js     all API routes (auth, transactions, admin)
lib/db.js        Neon connection, schema creation, super admin seeding
public/          index.html, styles.css, app.js
vercel.json      routing + security headers
```
