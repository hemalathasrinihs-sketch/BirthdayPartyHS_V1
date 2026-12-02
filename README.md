# Make my Birthday Party

A single Next.js application using a modular monolith structure. The UI and REST Route Handlers live in this repository; feature services and MongoDB repositories are separated into backend modules. Scheduled jobs will use EventBridge Scheduler and Lambda from the same codebase.

## Local development

1. Use Node.js 20.19 or later and npm. Next.js itself supports Node.js 20.9+, but a resolved ESLint dependency requires 20.19+.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local` and provide an Auth.js secret, Google OAuth credentials, and a MongoDB connection/database. Keep `.env.local` private.
4. Run `npm run dev` and open `http://localhost:3000`.

The sign-in placeholder uses Google only. Google OAuth requires credentials configured for the local callback URL. MongoDB profile persistence occurs when an organizer signs in.

## Validation commands

- `npm run lint`
- `npm run typecheck`
- `npm test`
- `npm run test:e2e` (requires the Playwright Chromium browser; install it with `npx playwright install chromium` when needed)
- `npm run build`

The initial pages are placeholders. Party management features will be added after the open design decisions in `docs/architecture/OPEN_DECISIONS.md` are reviewed.
