# BARQ API — Railway Preview

The active Preview hosting path is a single Railway service running the standalone Node.js API:

- Start command: `node node_server.mjs`
- HTTP entrypoint: `node_server.mjs`
- Shared BARQ route handler: `src/src/index.js`
- BARQ Admin is mounted in the same process under `/admin`
- Database access is provided through the shared libSQL adapter.

The Worker-compatible route module is retained as shared application code hosted by Node.js. Its presence does **not** mean that the active Preview service is deployed as a Cloudflare Worker.

## Cloudflare compatibility files

Wrangler configuration and the Worker source are intentionally retained for legacy isolated testing and fallback compatibility. They are not the Railway service start command. This maintenance change does not delete or rewrite Wrangler configurations, Cloudflare credentials, Railway variables, GitHub credentials, AI-provider keys, owner credentials, or server connection settings.

## Railway runtime audit

Run:

```sh
npm run audit:runtime-portability
```

The audit checks that the active start command and Node.js adapter remain wired to the shared BARQ route handler. It also reports the Worker environment reference inventory without reading or printing secret values.

The audit is static: it does not prove live sign-in, Gemini/Groq responses, phone behavior, Tigris access, or successful media uploads.

## Database and migration safety

Railway Preview uses libSQL through the Node.js database adapter. Admin migration paths are guarded for Preview and must not be enabled in Production without a separately approved release plan. Do not point Preview at a production database.

The older Cloudflare D1 migration instructions and Wrangler fixtures apply only to the retained legacy Worker setup; they are not instructions for operating the active Railway service.

## Media storage

The shared route implementation retains the S3-compatible/Tigris adapter. Successful remote upload and cleanup still depend on valid storage credentials being present in the runtime. A passing static audit or Railway health check does not prove that those credentials are configured or that media upload works.

## Release controls

Do not merge a maintenance branch, change Railway service settings, rotate credentials, run production migrations, or deploy Production without explicit approval.
