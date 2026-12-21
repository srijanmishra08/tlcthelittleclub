# The Little Club

Landing page (`public/index.html`) and childcare enquiry app (Next.js).

| Page | Who |
|---|---|
| `/book` | Parents submit hourly or day-service enquiries in Raipur and Delhi |
| `/staff/login` | Manager sign in |
| `/admin` | Managers view their city's enquiry calendar and full details |
| `/staff/password` | Managers change their account email and password |

A submission saves the full form on the requested calendar date or date range, then opens WhatsApp with the enquiry reference and form details. The parent reviews the message and taps Send. The calendar refreshes when a new enquiry for the manager's city arrives.

## Run locally

Needs Node 22.18 or newer.

    cp .env.example .env.local   # set ADMIN_EMAIL and ADMIN_PASSWORD
    npm install
    npm run dev

Without `DATABASE_URL` or the Supabase variables an embedded database is kept in `.data/`.
Tests: `npm test`. Types: `npm run typecheck`.

## Deploy: Vercel and Supabase

`vercel.json` sets the framework to Next.js, so the Vercel project needs no preset.

The app reaches Supabase through its HTTP API with the project URL and the secret key, so no
database password or certificate is needed. (A Postgres connection string still works: see the
alternative at the end of this section.)

### 1. Create the tables

Automatic (recommended): add `SUPABASE_ACCESS_TOKEN` to Vercel (Supabase > Account > Access Tokens,
marked Sensitive). On start the app sees missing or outdated tables and creates them through the
Supabase Management API, so nobody runs SQL by hand. The token can manage every project in that
Supabase account; keep it only in Vercel's encrypted variables. Without it, do this once by hand:

In the Supabase dashboard open **SQL Editor**, start a **New query**, paste the whole of
[`supabase/setup.sql`](supabase/setup.sql) and click **Run**. It creates the tables and the functions
the app calls, and records which version of the schema it is.

Run it again whenever `supabase/setup.sql` changes in a new release (it is safe to run more than
once). Until then that release answers `/api/health` with 503 and logs `SCHEMA_OUTDATED`.
After changing `lib/schema.ts`, regenerate the file with `npm run setup-sql`; a test fails while
it is out of date.

### 2. URL and secret key

In the Supabase dashboard:

- the project URL, `https://<project-ref>.supabase.co` (under **Project Settings → Data API**, or in
  the **Connect** dialog), is `SUPABASE_URL`;
- under **Project Settings → API Keys → Secret keys**, create or reveal a key starting `sb_secret_`:
  that is `SUPABASE_SECRET_KEY`.

**The secret key gives full access to the database, bypassing every access rule.** Keep it only in
Vercel's encrypted environment variables: never in the code, a `.env` file that is committed, a
chat or the browser. If it leaks, delete it in the same dashboard page and create a new one.
The publishable key is not used and is refused.

### 3. Environment variables in Vercel

Project → **Settings → Environment Variables**. Add each for **Preview** and for **Production**:

| Name | Value | Sensitive |
|---|---|---|
| `SUPABASE_URL` | the project URL from step 2 | |
| `SUPABASE_SECRET_KEY` | the `sb_secret_...` key from step 2 | yes |
| `ADMIN_EMAIL` | first manager's email | |
| `ADMIN_PASSWORD` | first Raipur manager's password, at least 8 characters | yes |
| `DELHI_MANAGER_EMAIL` | optional initial Delhi manager email | |
| `DELHI_MANAGER_PASSWORD` | optional initial Delhi manager password | yes |

Tick **Sensitive** for the secret key and the password, so that nobody can read them back.
Do not also set `DATABASE_URL` or `POSTGRES_URL`: either one takes precedence over the key.

The `ADMIN_` values create the first Raipur manager while that city has none. The `DELHI_MANAGER_` values do the same for Delhi. Changing these variables later does not change existing accounts (use **Account** after signing in). A separate Supabase project for Preview keeps test bookings out of the
real data; with one shared database, whatever you do on a preview is live data.

Variables apply to new deployments only, so redeploy after adding or changing them.

### 4. Region

Under **Settings → Functions**, set the function region to the one nearest the Supabase project
(Mumbai `bom1` for a Mumbai database). Every query is a request to Supabase, and some pages run
many one after another.

### 5. Check the preview

Open `https://<preview-url>/api/health` (sign in to Vercel first if the preview is protected).

- `{"ok":true}`: the database answers and its schema is the current one.
- `{"ok":false}` (status 503): look for `Health check failed:` in the deployment's runtime logs.

| Logged | Meaning |
|---|---|
| `SCHEMA_OUTDATED` | `supabase/setup.sql` has not been run, or not since it last changed: step 1 |
| `DATABASE_URL_MISSING` | neither the Supabase pair nor a connection string is set for this environment |
| `SUPABASE_URL_INVALID` | `SUPABASE_URL` is not an `https://` address |
| `SUPABASE_SECRET_KEY_INVALID` | the key is not an `sb_secret_` key (the publishable key, for example) |
| `HTTP_401`, `HTTP_403` | the key is wrong, deleted, or for another project |
| `42501` | permission denied: the key is not a secret key, or step 1 was not completed |
| `ENOTFOUND`, `SUPABASE_UNREACHABLE` | wrong project URL, or the project is paused |
| `SUPABASE_TIMEOUT` | Supabase did not answer within 10 seconds |

A healthy check can still come with `First manager not created:` in the logs: `ADMIN_PASSWORD`
must have 8 to 200 characters, and `ADMIN_EMAIL` must not belong to a caregiver.

Then confirm `/` displays the enquiry links, `/book` offers dates and times for both cities, and submitting a test enquiry saves it on the correct calendar before opening WhatsApp. Sign in at `/staff/login` with both city managers and verify each sees their own city.

### Alternative: a Postgres connection string

Instead of the two Supabase variables, set `DATABASE_URL` (or connect the Supabase project to
Vercel with Supabase's Vercel integration, which fills in `POSTGRES_URL`). The app then connects
to Postgres directly, creates and updates the tables itself on first contact (no `setup.sql`), and
needs the database's CA certificate:

- `DATABASE_URL`: in the Supabase dashboard click **Connect** and copy the **Transaction pooler**
  string, `postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:6543/postgres`.
  Replace `[YOUR-PASSWORD]` with the database password, percent-encoding any of `@ : / ? # %` in it
  (`@` is `%40`, `#` is `%23`). Do not use the direct `db.<project-ref>.supabase.co` host: it is
  IPv6 only and Vercel cannot reach it.
- `DATABASE_CA_CERT`: **Database → Settings → SSL Configuration → Download certificate**; the whole
  text of that file, `BEGIN` and `END` lines included (several lines, or one line with `\n` between them).

On this route the health check can also log `DATABASE_URL_INVALID`, `DATABASE_CA_CERT_INVALID` or
a code containing `CERT` (certificate), `28P01` (wrong database password), or `Error` (usually a
connection that timed out: check host and port).

## Before going live

- Complete the deploy steps above.
- The Supabase API route is tested against embedded Postgres behind a stand-in for Supabase's API,
  and the `pg` route against embedded Postgres behind a local socket; neither against Supabase
  itself, nor with parallel requests. The preview check is the first real test.
- Publish a privacy policy: the form collects details about children.

Not built yet: WhatsApp/Instagram auto-reply and forgotten-password reset. Optional manager email notifications are configured with `RESEND_API_KEY`, `NOTIFY_EMAIL`, and `NOTIFY_FROM`.

Sign-in and booking limits by IP address apply on Vercel only; elsewhere the address cannot be trusted.
