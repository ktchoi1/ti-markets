# Tiger Markets

Play-money prediction market for Tiger Inn, a Princeton eating club. It was built for ECE/COS 473 (Elements of Tokenized Finance), Fall 2026. Members create markets, trade against a logarithmic market scoring rule (LMSR), and resolve them with a photo, a dispute window, and administrator review.

The original development history is in a private repository and is available to course staff on request.

## Stack

- Next.js 16, React 19, TypeScript
- PostgreSQL, via Supabase in deployment
- LMSR pricing in `lib/lmsr`
- A Netlify scheduled function for price snapshots

## Market rules

- Default liquidity parameter `b` is 100. Creators can set 5 to 10,000.
- New accounts start with 1,000 play-money credits (`STARTING_BALANCE`).
- A market has 2 to 12 outcomes.
- Trading rules are `unrestricted`, `subject_allowed_outcomes`, and `position_cap`. YES-only subject trading is `subject_allowed_outcomes` limited to the affirmative outcome. The exposure cap is a per-market share limit, not a fixed constant.

`executeTrade` holds one Postgres transaction for the whole trade. It locks the idempotency key, then the market and its outcomes, then the wallet and positions, and only then prices the trade. Rounding on buys and sales favors the market maker so rounding cannot create play money.

## Run locally

Node 22+, npm, and Postgres (the Supabase CLI, or any local database).

```bash
cp .env.example .env.local
npm install
# apply supabase/migrations/*.sql and supabase/seed.sql
npm run dev
```

In `.env.local`, set `ENABLE_LOCAL_MOCK_AUTH=true` and a `MOCK_AUTH_SECRET` of at least 32 characters. Mock authentication also requires `NODE_ENV=development`.

Seeded accounts use `@example.test` addresses. `admin@example.test` is an administrator. The others are `alex`, `jordan`, `morgan`, `casey`, `riley`, `quinn`, `skyler`, `jamie`, `drew`, and `avery`.

`ENABLE_DEMO_ADMIN` is off unless set to `true`. When it is on, the app can open a shared administrator session for `DEMO_ADMIN_EMAIL` (default `admin@example.test`).

## Tests

```bash
npm test
npm run typecheck
```

`npm test` runs the unit tests. Integration tests are skipped unless `TEST_DATABASE_URL` is set. They drop and recreate the `public` schema, so the URL must be a disposable database:

```bash
DATABASE_URL=postgresql://postgres:password@127.0.0.1:55432/test \
TEST_DATABASE_URL=postgresql://postgres:password@127.0.0.1:55432/test \
npm run test:integration
```

## Deployment

Apply `supabase/migrations` before deploying. `SUPABASE_SERVICE_ROLE_KEY` is server-only and is required for the private evidence bucket. Point `DATABASE_URL` at the pooled server connection and keep the application pool small.

On Netlify, `netlify/functions/capture-snapshots.ts` runs every five minutes on published deploys. `/api/cron/snapshots` is the same job for an external scheduler and requires `CRON_SECRET`. `SNAPSHOT_LEAD_MINUTES` defaults to 60. `DISPUTE_WINDOW_MINUTES` defaults to 1440 (24 hours).
