# The Little Club

Landing page (`public/index.html`) plus a booking app (Next.js).

| Page | Who |
|---|---|
| `/book` | Parents send a request |
| `/booking/<token>` | Parent's private status and payment page |
| `/staff` | Caregivers: accept requests, set hours and days off |
| `/admin` | Manager: calendar, approvals, team |

Parents pick an occasion (list in `lib/rules.ts`) and a city (Raipur or Delhi) and type their own location. Rates per city are in `lib/rules.ts`;
a city with no rates (Delhi, for now) cannot be booked. Caregivers belong to one city. The terms shown on `/book` are in `lib/terms.ts`.

Flow: request → caregiver(s) accept → manager approves → parent pays advance by UPI → manager marks it received → confirmed.

## Run locally

Needs Node 22.18 or newer.

    cp .env.example .env.local   # set ADMIN_EMAIL and ADMIN_PASSWORD
    npm install
    npm run dev

Without `DATABASE_URL` an embedded database is kept in `.data/`.
Tests: `npm test`. Types: `npm run typecheck`.

## Payment QR

Save it as `public/upi-qr.png`, then rebuild.

## Deploy: Vercel and Supabase

`vercel.json` sets the framework to Next.js, so the Vercel project needs no preset.
**Do not merge into `main` until the preview of this branch passes the checks in step 5.**

### 1. Connection string

Easiest: connect the Supabase project to the Vercel project with Supabase's Vercel integration
(Supabase dashboard > Project Settings > Integrations > Vercel). It fills in `POSTGRES_URL`, which the
app reads when `DATABASE_URL` is not set, so nobody copies the database password. You still add
`DATABASE_CA_CERT`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`. To set the string by hand instead:

In the Supabase dashboard click **Connect** and copy the **Transaction pooler** string:

    postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:6543/postgres

Copy yours rather than typing this one; the host differs between projects. Replace `[YOUR-PASSWORD]`
with the database password, percent-encoding any of `@ : / ? # %` in it (`@` is `%40`, `#` is `%23`).
Do not use the direct `db.<project-ref>.supabase.co` host: it is IPv6 only and Vercel cannot reach it.

### 2. CA certificate

Supabase signs its database certificates with its own authority, and the app verifies them.
In the dashboard open **Database → Settings → SSL Configuration** and click **Download certificate**.
The whole text of that file, `BEGIN` and `END` lines included, is the value of `DATABASE_CA_CERT`.

### 3. Environment variables in Vercel

Project → **Settings → Environment Variables**. Add each for **Preview** and for **Production**:

| Name | Value |
|---|---|
| `DATABASE_URL` | the string from step 1 |
| `DATABASE_CA_CERT` | the certificate text from step 2 (several lines, or one line with `\n` between them) |
| `ADMIN_EMAIL` | first manager's email |
| `ADMIN_PASSWORD` | first manager's password, at least 8 characters |

The Supabase API keys (publishable and secret) are **not** needed: the app talks to Postgres directly.
Do not add them.

The two `ADMIN_` values create the first manager only while no manager exists; changing them later
does not change that account (change the password under **Password** after signing in). A separate Supabase project for Preview keeps test bookings out of the
real data; with one shared database, whatever you do on a preview is live data.

Variables apply to new deployments only, so redeploy after adding or changing them.

### 4. Region

Under **Settings → Functions**, set the function region to the one nearest the Supabase project
(Mumbai `bom1` for a Mumbai database). Some pages run many queries one after another.

### 5. Check the preview

Open `https://<preview-url>/api/health` (sign in to Vercel first if the preview is protected).

- `{"ok":true}`: the database answers. The tables are created on this first contact.
- `{"ok":false}` (status 503): look for `Health check failed:` in the deployment's runtime logs.

| Logged | Meaning |
|---|---|
| `DATABASE_URL_MISSING`, `DATABASE_URL_INVALID` | variable absent for this environment, or malformed |
| `DATABASE_CA_CERT_INVALID`, or a code containing `CERT` | wrong or missing certificate |
| `ENOTFOUND` | wrong host (or the IPv6-only direct host) |
| `28P01` | wrong database password |
| `Error` | usually a connection that timed out: check host and port, and that the project is not paused |

A healthy check can still come with `First manager not created:` in the logs: `ADMIN_PASSWORD`
must have 8 to 200 characters, and `ADMIN_EMAIL` must not belong to a caregiver.

Then confirm `/` shows the landing page, `/book` loads and offers times once a caregiver has hours,
you can sign in at `/staff/login`, and one test booking goes through: request, accept, approve, mark paid.

## Before going live

- Complete the deploy steps above.
- The `pg` code is tested against embedded Postgres behind a local socket, not against Supabase
  or its pooler. The preview check is the first real test.
- Publish a privacy policy: the form collects details about children.

Not built yet: email, ID upload, online payment, WhatsApp/Instagram auto-reply,
automatic expiry of unanswered requests, forgotten-password reset.

Sign-in and booking limits by IP address apply on Vercel only; elsewhere the address cannot be trusted.
