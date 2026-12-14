# BARQ infrastructure architecture (approved target)

## Active runtime

- Product: BARQ.
- API host: Railway project `BARQ Preview`.
- Project ID: `72c87c77-a70e-4d14-9066-e300fdd1c8d3`.
- Environment: `preview` (`847982e0-5c46-4c12-b48f-e28e248b1aa5`).
- Service: `BARQ API` (`5a133ee2-560a-42b5-8a00-c5c1f3791495`).
- Public API: `https://barq-api-preview.up.railway.app`.
- Runtime: Node.js via `node /app/node_server.mjs`.
- Database: the existing Railway runtime's libSQL connection (`LIBSQL_URL` and its server-side auth token where configured). Do not substitute the historical Cloudflare D1 database.
- Object storage: existing Tigris bucket `barq-preview-media`, S3-compatible API, region `auto`.

## Cloudflare's approved role

Cloudflare is DNS-only for the active BARQ architecture. It is not the API host, object-storage provider, Worker runtime, or application database.

- Keep DNS records that are intentionally used by BARQ.
- Do not deploy BARQ Workers from Wrangler.
- Do not create, migrate, or write to Cloudflare D1 for the active BARQ runtime.
- Do not change DNS records until the current zone, records, and target host are verified.
- Historical Wrangler files and D1 migration assets are retained for traceability; their presence does not make them active infrastructure.

## Tigris configuration

The Railway `BARQ API` service must receive these server-side variables:

- `TIGRIS_BUCKET=barq-preview-media`
- `TIGRIS_ACCESS_KEY_ID`
- `TIGRIS_SECRET_ACCESS_KEY`
- `OBJECT_STORAGE_REGION=auto` (the code defaults to `auto`)
- `OBJECT_STORAGE_ENDPOINT` is optional; the code defaults to the bucket's Tigris endpoint.
- `OBJECT_STORAGE_BUCKET` and the `OBJECT_STORAGE_*` credential aliases are optional overrides only.

Never commit credentials, print them in logs, place them in the mobile app, or ask the owner to paste them into chat.

The current Node API already uses the S3-compatible signer in `src/src/runtime_adapters.js` and passes the storage variables through `node_server.mjs`. Upload/download requests are handled by the authenticated BARQ API using server-side S3-compatible requests. Do not replace existing media routes or database records as part of this infrastructure change. A separate client-side presigned-upload flow is not assumed or introduced by this change.

## Current verified blocker

The Railway variable-name inspection showed `TIGRIS_BUCKET` but did not show `TIGRIS_ACCESS_KEY_ID` or `TIGRIS_SECRET_ACCESS_KEY`. Railway OAuth redacts variable values, so the bucket's configured value could not be independently confirmed. Runtime logs reported:

`Media storage credentials are not configured`

Therefore, Tigris upload/download is not yet verified. This change does not invent or replace credentials. Once the two existing Tigris credentials are safely configured on the Railway Preview service, run:

- `node scripts/check-tigris-env.mjs` for a non-secret configuration preflight.
- `node scripts/tigris-upload-smoke.mjs` for a tiny upload, HEAD verification, and cleanup under `barq-diagnostics/`.

The smoke test is intentionally limited to `barq-preview-media` and must run only after the credentials are present.

## Deployment safety

The Cloudflare Worker deployment, fallback Worker deployment, Admin Worker deployment, and D1 provisioning/migration workflows are disabled at the job level on the approved architecture branch. Read-only or dry-run validation workflows may remain for historical compatibility. Railway remains the active runtime.

No production deploy, database migration, DNS mutation, resource deletion, or merge is authorized by this document.
