import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { applyPreviewMigrations } from "./scripts/barq-preview-db-bootstrap.mjs";

test("Preview database bootstrap creates the Worker schema and is repeatable", async () => {
  const client = createClient({ url: "file::memory:" });
  try {
    const first = await applyPreviewMigrations(client);
    assert.equal(first.applied.length, first.total);
    const second = await applyPreviewMigrations(client);
    assert.equal(second.applied.length, 0);

    const tables = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    );
    const names = new Set(tables.rows.map(row => row.name));
    for (const table of ["users", "messages", "chat_groups", "group_members",
      "recovery_rate_limits", "media_upload_sessions", "device_sessions"]) {
      assert.ok(names.has(table), "expected table " + table);
    }

    await client.execute({
      sql: "INSERT INTO users (id, username, display_name, password_hash, password_salt, phone) VALUES (?, ?, ?, ?, ?, ?)",
      args: ["preview-test-user", "preview_test_user", "Preview Test", "hash", "salt", "+10000000000"]
    });
    const user = await client.execute({
      sql: "SELECT username FROM users WHERE id = ?",
      args: ["preview-test-user"]
    });
    assert.equal(user.rows[0]?.username, "preview_test_user");
  } finally {
    await client.close();
  }
});
