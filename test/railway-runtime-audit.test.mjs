import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("Railway is the active host while the shared Worker-compatible routes remain embedded", async () => {
  const [pkg, server, audit, readme] = await Promise.all([
    read("package.json").then(JSON.parse),
    read("node_server.mjs"),
    read("scripts/barq-runtime-portability-audit.mjs"),
    read("README.md")
  ]);

  assert.equal(pkg.scripts.start, "node node_server.mjs");
  assert.match(server, /import worker from ["']\.\/src\/src\/index\.js["']/);
  assert.match(server, /fetchHandler = worker\.fetch/);
  assert.match(server, /createLibsqlDatabaseProvider/);
  assert.match(audit, /activeRuntime: "Railway Node\.js service"/);
  assert.match(audit, /not the active Railway entrypoint/);
  assert.match(readme, /The active Preview hosting path is a single Railway service/);
  assert.match(readme, /not mean that the active Preview service is deployed as a Cloudflare Worker/);
});

test("Railway runtime audit does not inspect or print credential values", async () => {
  const audit = await read("scripts/barq-runtime-portability-audit.mjs");
  assert.match(audit, /does not inspect or print secret values/);
  assert.doesNotMatch(audit, /process\.env\.[A-Z0-9_]+/);
});
