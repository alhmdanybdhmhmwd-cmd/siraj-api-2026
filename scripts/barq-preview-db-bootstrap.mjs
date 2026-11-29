import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS_DIR = join(ROOT, "migrations");

// The Preview fixture is intentionally explicit. Never glob arbitrary SQL
// migrations into a runtime database: production migrations require review.
const PREVIEW_MIGRATIONS = [
  "0003_preview_core_schema.sql",
  "0001_recovery_codes.sql",
  "0002_revoked_sessions.sql",
  "0004_preview_message_replies.sql",
  "0005_preview_message_edits.sql",
  "0006_preview_message_reactions_pins.sql",
  "0007_preview_group_roles.sql",
  "0008_spark_text_styles.sql",
  "0009_ephemeral_messages.sql",
  "0010_resumable_media_uploads.sql",
  "0011_resumable_media_chunks.sql",
  "0012_retain_legacy_chat_attachments.sql",
  "0013_media_upload_integrity.sql",
  "0014_private_conversation_visibility.sql",
  "0015_hidden_ephemeral_messages.sql",
  "0016_media_upload_caption.sql",
  "0017_device_sessions.sql"
];

export async function applyPreviewMigrations(client, options = {}) {
  if (!client || typeof client.execute !== "function" ||
      typeof client.executeMultiple !== "function") {
    throw new TypeError("A libSQL client with execute and executeMultiple is required");
  }
  const directory = options.migrationsDir || MIGRATIONS_DIR;
  await client.execute("PRAGMA foreign_keys = ON");
  await client.execute(`CREATE TABLE IF NOT EXISTS barq_schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);

  const available = new Set(await readdir(directory));
  const appliedNow = [];
  for (const name of PREVIEW_MIGRATIONS) {
    if (!available.has(name)) throw new Error("Required Preview migration is missing: " + name);
    const existing = await client.execute({
      sql: "SELECT name FROM barq_schema_migrations WHERE name = ?",
      args: [name]
    });
    if (existing.rows?.length) continue;

    const sql = await readFile(join(directory, name), "utf8");
    if (!sql.trim()) throw new Error("Preview migration is empty: " + name);
    // Each migration and its ledger entry commit together. A failed migration
    // is rolled back and retried on the next boot; no tables or user rows drop.
    const escapedName = name.replaceAll("'", "''");
    try {
      await client.executeMultiple(
        "BEGIN IMMEDIATE;\n" + sql +
        "\nINSERT INTO barq_schema_migrations(name) VALUES ('" + escapedName + "');\nCOMMIT;"
      );
    } catch (error) {
      try { await client.execute("ROLLBACK"); } catch {}
      throw new Error("Preview database migration failed (" + name + "): " + error.message, { cause: error });
    }
    appliedNow.push(name);
  }

  const requiredTables = ["users", "messages", "chat_groups", "group_members",
    "recovery_rate_limits", "media_upload_sessions", "device_sessions"];
  for (const table of requiredTables) {
    const result = await client.execute({
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      args: [table]
    });
    if (!result.rows?.length) throw new Error("Preview database is missing required table: " + table);
  }
  return { applied: appliedNow, total: PREVIEW_MIGRATIONS.length };
}
