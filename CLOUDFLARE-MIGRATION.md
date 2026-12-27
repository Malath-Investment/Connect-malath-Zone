# Malath Connect: Cloudflare migration

These changes add a Cloudflare Workers backend and private R2 storage. They do not
change the live domain or copy production data automatically. Vercel and the local
Node server remain supported. Never deploy only the static frontend: registrations,
staff login, uploaded documents and printed QR redirects need the backend.

## What is included

- The existing API runs behind Cloudflare's Node HTTP adapter.
- R2 stores the same campaign JSON paths and private media. Conditional writes
  protect edits and notification retries from overwriting newer versions.
- Authenticated multipart uploads retain the 250 MiB file limit without sending
  one oversized request or buffering the complete upload in a Worker.
- The bundled film exceeds Workers' 25 MiB asset limit. The build excludes it
  from static assets and records it in `.cloudflare/large-assets.json`; the R2
  seed command preserves its original `/Malath-Film.mp4` address.
- Existing staff password hashes and printed `/q/...` paths are retained.
- The existing SMTP/Resend notification implementation remains. Preview workers
  disable outbound mail. Verify production delivery before the DNS switch.

## 1. Apply and test

Create a `cloudflare-backend` branch in GitHub Desktop, copy the supplied changed
files into the existing Connect repository, commit, and publish that branch.
Do not put these files in the main marketing website repository.

Use Node 24 and run:

```
npm ci
npm test
npm run build:cloudflare
npm run test:cloudflare
npx wrangler deploy --dry-run
```

In Cloudflare use a **separate** Workers project named `malath-connect`, importing
this Connect repository and branch. Build command: `npm run build:cloudflare`.
Deploy command: `npx wrangler deploy`. Root: `/`.

## 2. Create private storage and a preview

In Malath's Cloudflare account, enable R2 after reviewing its billing prompt and
usage allowances. R2/Workers are metered products; this migration avoids Vercel
Pro, but does not promise a zero-cost hosting service.

Create two private buckets with public access disabled:

- `malath-connect-preview`
- `malath-connect-data`

The default Worker uses only the preview bucket and `preview/` paths. The
`production` environment uses the production bucket and `campaign/` paths.
Never bind preview deployments to production storage.

Configure a lifecycle rule to abort incomplete multipart uploads after one day.
The small `preview/uploads/` and `campaign/uploads/` JSON slot records may be
expired after one day as well. Never expire leads, settings, history or published
media as part of that rule.

Add a random `ADMIN_KEY` of at least 24 characters as a Worker secret for each
environment. Use a different secret in preview. Secrets never use VITE_ variables.
For an existing staff password, production can preserve `ADMIN_PASSWORD_HASH`;
restored `campaign/settings/security.json` takes precedence over that variable.

For CLI deployment after account login:

```
npx wrangler secret put ADMIN_KEY
npm run deploy:cloudflare
```

Open the workers.dev URL. Test staff login, both consent-based registration forms,
QR redirects, project edits, PDF upload, an upload bigger than 8 MiB, file seeking,
Arabic, mobile views and the stats/CSV screens using synthetic data only. Preview
QR exports are intentionally marked TEST. Production uses the fixed origin
`https://connect.malathinvestment.com`.

The default CPU budget on Workers Free may be too low for the existing scrypt
password verification. Keep that verification intact; test on the actual account.
If Cloudflare reports CPU-limit errors, use an appropriate Workers plan or plan
an explicitly reviewed authentication migration rather than lowering password
security. Per-instance application rate limits remain as in the original app;
configure edge rate limiting for production login/registration traffic as needed.

## 3. Export and migrate the original data

Do not recreate the existing Blob store and do not delete the original project.
First make a backup using `backup.js` and the original private Blob token from the
old project's environment, on a trusted computer. Set the token privately in that
computer's environment. Do not paste it into chat, source files, or command history.
Choose a new backup directory **outside this repository**:

```
node backup.js export /absolute/private/backup-directory
node scripts/migrate-r2.js check /absolute/private/backup-directory
```

Before the FINAL export, pause writes on the original deployment. The source
must be running the updated API with the `MIGRATION_READ_ONLY` guard in this
branch; setting a variable on an unpatched deployment does not pause it. On that
updated original deployment, set `MIGRATION_READ_ONLY=1` and redeploy. Verify that
registration and editing POSTs return 503 and QR GETs no longer add analytics.
Then export to a fresh directory. Keep that source read-only through cutover.

Create an R2 S3 API token scoped only to the intended destination bucket. Set
`CF_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET` privately
on the trusted computer. For production, `R2_BUCKET=malath-connect-data`.

```
node scripts/migrate-r2.js restore-empty /absolute/private/final-backup-directory
node scripts/migrate-r2.js seed-media
```

The restore validates every source checksum before writing, refuses a nonempty
`campaign/` prefix, creates objects without overwriting, and verifies each remote
object by downloading and hashing it. The seed command uploads built oversized
media to `static/`. It refuses to overwrite existing objects. If an operation
fails partway, stop and inspect the partial target; do not empty the source or
blindly rerun the import. Encrypt and retain the backup under Malath's control.

## 4. Configure production secrets and validate

Use a separate Cloudflare Worker deployment for production. With the CLI:

```
npx wrangler secret put ADMIN_KEY --env production
npx wrangler secret put ADMIN_PASSWORD_HASH --env production
npm run deploy:cloudflare:production
```

Set the SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM values through
Cloudflare's secret/variable UI using the existing configuration, OR configure the
existing Resend path with a verified sender, MAIL_FROM and RESEND_API_KEY. Never
use both accidentally. No notification provider is provisioned by this patch.
Do not set BLOB_READ_WRITE_TOKEN or VERCEL=1 on the Cloudflare Worker.

Verify restored records/counts, uploaded documents, profile/film/anthem playback,
staff login, notification receipt and printed QR paths on the new service. Use
synthetic test registrations clearly labelled for later deletion; these can send
real production emails once mail is enabled. Do not send tests without the inbox
owner's authorization. A homepage or successful build alone is not acceptance.

## 5. Move the subdomain only after acceptance

Keep the root website and Microsoft 365 MX/TXT/SRV records unchanged. The only
Connect DNS names currently involved are `connect` and `www.connect`.

Record both existing Vercel CNAME targets for rollback. After production tests,
remove the old `connect` CNAME and attach `connect.malathinvestment.com` as a
custom domain to **malath-connect-production**, not to the marketing website.
Handle `www.connect` separately if it is required; custom-domain TLS must cover it.
Test HTTPS, an actual printed QR, login, registration, email and media again.

If rollback is needed after the new service has accepted writes, freeze both
sides and reconcile new registrations/settings before resuming the old service.
Do not simply switch back and lose records written to R2. Keep the old Vercel
project and Blob store until the migration and backup restore are accepted.
Only then rotate legacy storage/SMTP/staff credentials and remove old access.
