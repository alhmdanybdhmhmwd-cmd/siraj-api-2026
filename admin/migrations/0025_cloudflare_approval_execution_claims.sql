-- Prevent replaying an approved Cloudflare mutation after its first execution attempt.
-- A claim is created atomically before the external API call; uncertain outcomes require a fresh owner approval.
CREATE TABLE IF NOT EXISTS admin_cloudflare_approval_claims (
  approval_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_subject TEXT NOT NULL,
  action TEXT NOT NULL,
  args_json TEXT NOT NULL,
  claimed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (approval_id) REFERENCES admin_approvals(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);
