# Malath Connect: strictly free Cloudflare migration

This revision SUPERSEDES the earlier R2-based update. It uses Workers Free,
D1 Free for JSON records, and Workers KV Free for chunked media. No R2 bucket,
Vercel Pro subscription, Workers Paid upgrade, or new paid mail service is required
by this code. Do not enable a paid plan or paid overages. Free limits can stop the
service; a $0 plan cannot guarantee unlimited availability or capacity.

The original Vercel deployment and Blob store are not changed by these files.
Vercel and the standalone Node server still work when STORAGE_BACKEND is unset.

## Apply this revision

In GitHub Desktop select Connect-malath-Zone and the cloudflare-backend branch.
Copy this ZIP's contents into the repository folder, merging folders/replacing
matching files. Commit "Use strictly free Cloudflare storage" and push the branch.
Do not merge into main or change live DNS yet. The r2.js/r2-media.js compatibility
shims no longer use R2. scripts/migrate-r2.js refuses to run and directs you here.

Node 24 checks:

```
npm ci
npm test
npm run build:cloudflare
npm run test:cloudflare
npx wrangler deploy --dry-run
```

## Free account setup

First check Cloudflare's Workers plan is **Free**. Do not upgrade. Domain Free and
Workers Free are separate settings. R2 was activated in the dashboard, but no
buckets were created; leave it unused and inspect Billing > Subscriptions if you
want to cancel the unused R2 subscription. Do not cancel domain registration or
Microsoft 365 services. Nothing in this code accesses R2.

Create D1 databases in the Malath account:

- malath-connect-preview
- malath-connect-data

Create Workers KV namespaces:

- malath-connect-preview-media
- malath-connect-media

Copy the D1 database IDs and KV namespace IDs into wrangler.jsonc, replacing the
four zero-filled placeholders. Keep preview and production resources separate.
These IDs identify resources; API tokens and passwords must not be committed.

Apply migrations to each DB after logging into Malath's Cloudflare account:

```
npx wrangler d1 migrations apply malath-connect-preview --remote
npx wrangler d1 migrations apply malath-connect-data --remote --env production
```

Cloudflare dashboard > Workers & Pages > Create application > import the Connect
repository, branch cloudflare-backend. Worker name: malath-connect-free.
Build command: npm run build:cloudflare. Deploy command: npx wrangler deploy.
Root: /. Add ADMIN_KEY as a secret: use at least 32 random characters and a separate
value for preview. Do not use a VITE_ prefix. Do not set VERCEL=1, an R2 binding,
BLOB_READ_WRITE_TOKEN, or BLOB_STORE_ID on this Cloudflare Worker.

CLI alternative:

```
npx wrangler secret put ADMIN_KEY
npm run deploy:cloudflare
```

## Features and limits

- Staff login, password changes, consent-based registrations, project/QR edits,
  scan counts, CSV export and published media remain implemented.
- D1 stores the original record paths in an indexed table. Conditional writes
  reject stale configuration updates and duplicate notification retry claims.
- Each upload uses 8 MiB KV parts and D1 metadata. The original 250 MiB per-file
  limit remains, subject to the combined account's free capacity. Media is private
  in KV; the existing API publishes only referenced files.
- KV Free has 1 GiB total storage and daily operation limits. Uploading a 250 MiB
  file uses about one quarter of that storage. Superseded files and failed-upload
  chunks occupy space until cleaned up by an operator; keep an inventory/backup
  and remove only files proven unused. Do not delete active referenced parts.
- KV changes can take up to 60 seconds to become visible at other locations.
  Newly uploaded media may temporarily need a retry. Never delete a source copy
  because a new upload has not propagated yet.
- The bundled film is larger than Workers' 25 MiB static asset limit. The build
  excludes it and generates a media manifest. Seed it into KV before cutover;
  its original /Malath-Film.mp4 path remains unchanged.
- Workers Free has request/CPU limits; D1 and KV Free enforce operation/storage
  limits. Exhaustion produces errors, not paid overages while those services stay
  on Free. Protect registration/login routes against abuse using available free
  controls, and review usage. Low usage is not a guarantee against traffic spikes.
- The existing scrypt staff-password verification is preserved, not weakened.
  LOCAL runtime tests pass, but the actual Workers Free CPU limit must be tested
  on Malath's account. If login gets CPU-limit errors, STOP before cutover. Do not
  upgrade or lower password security without the owner's decision. The live
  Vercel service remains the fallback while a free authentication alternative is
  evaluated. No production availability claim is made by a successful local test.

## Preview acceptance

Test using synthetic data in the isolated preview resources: login, password
change, both registration types, consent errors, edit conflicts, QR redirects,
analytics, CSV, Arabic/mobile views, published PDFs, seeking and multipart uploads
larger than 8 MiB. Preview mail stays disabled. Use no real customer data here.
The original test suite also checks the existing mail retry behavior with mocks;
no real emails are sent by the automated tests.

## Preserve and migrate data

Do not delete the original Vercel project or Blob store. Export on a trusted
computer using the original Blob token privately in the environment:

```
node backup.js export /absolute/private/new-backup-directory
node scripts/migrate-free.js check /absolute/private/new-backup-directory
```

Choose a new backup directory outside the repository. It includes sensitive leads,
settings and password hashes. Encrypt it and keep it in Malath's private storage.
Never put backups, secrets, .env or .dev.vars files into Git or chat.

Before the FINAL export, the original deployment must be running the updated API
with MIGRATION_READ_ONLY support. Setting that variable on an unpatched original
build does nothing. Deploy the updated backward-compatible API to the original
service, set MIGRATION_READ_ONLY=1 and redeploy. Verify POSTs are blocked and QR
GETs no longer add events. Keep that source read-only during the final copy and
cutover. Export to a fresh directory after writes stop.

Create an API token restricted to the needed D1/KV resources where supported.
Set CF_ACCOUNT_ID, CF_API_TOKEN, CF_D1_ID and CF_KV_ID privately on that trusted
computer. Production IDs must refer to malath-connect-data and malath-connect-media.
Check enough account-wide KV headroom remains; the default film adds about 56 MiB.
Then run:

```
node scripts/migrate-free.js restore-empty /absolute/private/final-backup-directory
node scripts/migrate-free.js seed-media
```

The importer verifies all backup hashes first, refuses nonempty campaign data,
uses create-only inserts, verifies JSON round-trips, and verifies uploaded KV chunks
before publishing their metadata. It never modifies the source. If it fails,
stop and inspect the partial target; do not delete the source or blindly rerun.
A full new data restore requires an empty target campaign prefix. Keep a complete
backup including media; the records table alone is not a full backup.

## Production and email

Use the production Worker malath-connect-free-production with the production D1
and KV IDs. The default deployment uses preview resources, so it does not display
restored production data. CLI production setup:

```
npx wrangler secret put ADMIN_KEY --env production
npx wrangler secret put ADMIN_PASSWORD_HASH --env production
npm run deploy:cloudflare:production
```

ADMIN_PASSWORD_HASH may preserve the old configured password. A restored
campaign/settings/security.json hash overrides that fallback. Use a different
ADMIN_KEY for production from preview and rotate legacy secrets after handover.
PUBLIC_ORIGIN is set to https://connect.malathinvestment.com for production.

The existing SMTP/Resend implementation remains. Reuse the existing authorized
SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM configuration privately,
or an already-approved existing Resend configuration. Do not subscribe to a new
paid service. Test SMTP compatibility and actual receipt separately after inbox
owner authorization; a saved registration is not proof of mail delivery. If mail
is unavailable, leads remain saved with status for staff review/retry. Corporate
mailbox subscription ownership is a separate handover task.

## Move Connect only after acceptance

Test the production Worker URL: restored counts and QR destinations, profile,
film/anthem, login, forms, uploads and email. Test on the REAL Workers Free plan,
not only the local emulator. Do not proceed if required features fail or limits
are inadequate. Keep the old deployment available during evaluation.

Record the current CNAME targets for connect and www.connect. Once tests pass,
remove only the old connect CNAME and attach connect.malathinvestment.com as a
custom domain to malath-connect-free-production. Handle www.connect separately if
needed. Keep the marketing website's Worker and Microsoft 365 records unchanged.

If rollback is needed after production R2-free service has accepted writes, freeze
both sides and reconcile new leads/settings before switching back. Do not lose
records written to D1/KV. Keep the Vercel project and Blob store until production
acceptance and backup restore tests are complete. Then rotate credentials and
remove old access. No live account, data, DNS or billing changes are performed by
this code package.
