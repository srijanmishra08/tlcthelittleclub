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

## Before going live

- Set `DATABASE_URL` (Postgres), `ADMIN_EMAIL`, `ADMIN_PASSWORD` on the host.
- Set the Vercel framework preset to Next.js.
- The real-Postgres connection has not been tested yet; only the embedded database has.
- Publish a privacy policy: the form collects details about children.

Not built yet: email, ID upload, online payment, WhatsApp/Instagram auto-reply,
automatic expiry of unanswered requests, self-service password change, per-IP rate limiting.
