# Make my Birthday Party

A single Next.js application using a modular monolith structure. The UI and REST Route Handlers live in this repository; feature services and MongoDB repositories are separated into backend modules. Scheduled jobs will use EventBridge Scheduler and Lambda from the same codebase.

## Local development

1. Use Node.js 20.19 or later and npm. Next.js itself supports Node.js 20.9+, but a resolved ESLint dependency requires 20.19+.
2. Start the local MongoDB replica set with `docker compose up -d`. Docker Desktop (or Docker Engine with Compose) must be running. The initializer configures a single-node replica set for local development and testing.
3. Copy `.env.example` to `.env.local` and provide an Auth.js secret and Google OAuth credentials. The example MongoDB values connect to the local replica set; keep `.env.local` private.
4. Run `npm install` if dependencies are not installed.
5. Provision database indexes with `npm run db:indexes`. This command is safe to rerun and uses `MONGODB_URI` and `MONGODB_DB` from the process environment or `.env.local`. Run it against the intended database before application writes are enabled.
6. Run `npm run dev` and open `http://localhost:3000`.

The sign-in placeholder uses Google only. Google OAuth requires credentials configured for the local callback URL. MongoDB profile persistence occurs when an organizer signs in.

### MongoDB transactions and indexes

The application uses MongoDB multi-document transactions for operations that must update related records atomically. Transactions require a replica-set-capable MongoDB deployment; a standalone MongoDB server is not sufficient. MongoDB Atlas deployments support replica sets, and the local Compose service starts a single-node replica set. The local URI uses `directConnection=true` because the Docker replica set exposes one endpoint to the host.

The index command provisions the unique Google identity index and the event, membership, and active-membership indexes. In particular, the unique `activeEventMemberships.userId` index is required for the one-active-event rule. The command only creates or verifies indexes; it does not delete application data. If an existing index has incompatible options, MongoDB reports an error that must be resolved before writes continue.

Keep the local database volume between runs with `docker compose down`. Removing the volume with `docker compose down --volumes` permanently deletes local database data.

### MongoDB integration tests

`npm test` runs unit tests only. Integration tests require the explicit `RUN_MONGODB_INTEGRATION_TESTS=true` opt-in, the exact local Compose URI `mongodb://localhost:27018/?directConnection=true`, and a database name matching `birthday_party_test` or `birthday_party_test_<suffix>`. Remote hosts, Atlas/SRV URIs, other ports, and database names outside that prefix are rejected. Direct Vitest invocation uses the same guard.

Integration tests run the index provisioning command twice to verify it is repeatable. This provisions indexes in the dedicated local test database; it does not use the application `MONGODB_URI` or `MONGODB_DB` settings. Do not change the approved URI or test database name to point at another database.

Start the replica set with `docker compose up -d`, then configure the test target. In PowerShell, use `npm.cmd` to avoid PowerShell execution-policy issues with the `npm.ps1` shim:

```powershell
$env:MONGODB_TEST_URI = "mongodb://localhost:27018/?directConnection=true"
$env:MONGODB_TEST_DB = "birthday_party_test"
$env:RUN_MONGODB_INTEGRATION_TESTS = "true"
npm.cmd run test:integration

Remove-Item Env:MONGODB_TEST_URI
Remove-Item Env:MONGODB_TEST_DB
Remove-Item Env:RUN_MONGODB_INTEGRATION_TESTS
```

In bash:

```bash
MONGODB_TEST_URI="mongodb://localhost:27018/?directConnection=true" \
MONGODB_TEST_DB="birthday_party_test" \
RUN_MONGODB_INTEGRATION_TESTS="true" \
npm run test:integration
```

The integration tests use a uniquely named temporary collection and remove it afterward. CI should start the same Compose replica set and set these two environment variables before running the integration command.

## Validation commands

- `npm run lint`
- `npm run typecheck`
- `npm test`
- `npm run test:integration` (requires the local or CI replica set and the dedicated test environment variables above)
- `npm run test:e2e` (requires the Playwright Chromium browser; install it with `npx playwright install chromium` when needed)
- `npm run build`

The initial pages are placeholders. Party management features will be added after the open design decisions in `docs/architecture/OPEN_DECISIONS.md` are reviewed.

### Event token key configuration

The server requires `EVENT_TOKEN_KEYRING` and `EVENT_TOKEN_ACTIVE_KEY_VERSION`. The keyring is a JSON object mapping version identifiers to canonical base64url encodings of 32 cryptographically random bytes. Keep the keyring in `.env.local` or the deployment secret store; never commit real key material. The active version must exist in the configured keyring. Tokens are deterministic HMAC-SHA-256 values over a versioned domain label, purpose, event ID, key version, and token version, so links can be reconstructed after restarts without storing raw tokens.

Before issuing tokens during deployment or provisioning, register the configured key version in `eventTokenKeyVersions` by calling the server-side `registerEventTokenKeyVersion` operation with the application database and `EVENT_TOKEN_ACTIVE_KEY_VERSION`. Confirm it returns `ACTIVE`; token generation and verification fail closed if the registry entry is missing or revoked. Registration writes key-version metadata only, not key material. Every future key must use a new, immutable version identifier. Never replace the secret under an existing version identifier; keep prior versions configured for as long as their tokens still need to be reconstructed or accepted.

Token verification checks the `eventTokenKeyVersions` registry on the MongoDB primary with majority read concern on every request; it does not cache registry status and rejects tokens if registry status cannot be verified. Key-version revocation uses a primary update with majority write concern and is effective after majority acknowledgement. Revoking a key version immediately invalidates all its tokens, including previous invitation tokens within the normal 24-hour grace period.
