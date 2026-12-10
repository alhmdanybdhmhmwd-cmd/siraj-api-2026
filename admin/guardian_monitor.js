// BARQ Guardian periodic monitor: readiness, latency, database, media and
// process resources. Alerts once per outage, notifies recovery once, backs off
// while failing, and only runs declared non-destructive, reversible,
// scoped repair actions under an attempt cap.
import { mkdirSync, accessSync, constants } from "node:fs";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

const SECRET_KEY = /(secret|token|password|passwd|authorization|api[-_]?key|cookie|private|credential|signature)/i;
const SECRET_VALUE = [
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bgsk_[A-Za-z0-9]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  /([?&](?:token|key|secret|password|api_key)=)[^&\s]+/gi
];

export function redactSecrets(value, depth = 0) {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") {
    let out = value;
    for (const pattern of SECRET_VALUE) {
      out = out.replace(pattern, (match, prefix) => (typeof prefix === "string" && prefix.startsWith("?") || prefix?.startsWith?.("&") ? prefix : "") + "[REDACTED]");
    }
    return out.length > 2000 ? out.slice(0, 2000) + "…" : out;
  }
  if (Array.isArray(value)) return value.slice(0, 50).map(item => redactSecrets(item, depth + 1));
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = SECRET_KEY.test(key) ? "[REDACTED]" : redactSecrets(item, depth + 1);
    }
    return result;
  }
  return value;
}

/**
 * Append-only JSONL audit log. Without BARQ_GUARDIAN_AUDIT_DIR it writes to the
 * OS temp directory and reports durableAudit=false. No volume path is guessed.
 */
export function createGuardianAuditLog(env = process.env, { now = () => new Date() } = {}) {
  const configured = typeof env.BARQ_GUARDIAN_AUDIT_DIR === "string" ? env.BARQ_GUARDIAN_AUDIT_DIR.trim() : "";
  const temp = resolve(tmpdir());
  let directory = configured ? resolve(configured) : join(temp, "barq-guardian-audit");
  let durable = Boolean(configured) && directory !== temp && !directory.startsWith(temp + sep);
  let error = null;
  try {
    mkdirSync(directory, { recursive: true });
    accessSync(directory, constants.W_OK);
  } catch (cause) {
    error = cause?.code || "audit_dir_unavailable";
    durable = false;
    directory = join(temp, "barq-guardian-audit");
    try { mkdirSync(directory, { recursive: true }); } catch { /* reported via writeFailures */ }
  }
  const file = join(directory, "guardian-audit.jsonl");
  let writeFailures = 0;
  let queue = Promise.resolve();
  return {
    file,
    get durableAudit() { return durable; },
    get directoryError() { return error; },
    get writeFailures() { return writeFailures; },
    record(event, details = {}) {
      const line = JSON.stringify(redactSecrets({ at: now().toISOString(), event, ...details })) + "\n";
      queue = queue.then(() => appendFile(file, line, { flag: "a" })).catch(() => { writeFailures += 1; });
      return queue;
    },
    flush() { return queue; }
  };
}

async function timedFetch(fetchImpl, url, timeoutMs) {
  const started = Date.now();
  const response = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(timeoutMs), redirect: "manual" });
  try { await response.body?.cancel?.(); } catch { /* ignore */ }
  return { status: response.status, ms: Date.now() - started };
}

export function createGuardianMonitor(options = {}) {
  const {
    readyUrl = "",
    mediaUrl = "",
    database = null,
    fetchImpl = globalThis.fetch,
    intervalMs = 30_000,
    maxBackoffMs = 5 * 60_000,
    timeoutMs = 5_000,
    latencyThresholdMs = 2_000,
    heapThresholdBytes = 1.5 * 1024 ** 3,
    maxRepairAttempts = 3,
    onAlert = () => {},
    onRecovery = () => {},
    audit = null,
    repairActions = null,
    gc = typeof globalThis.gc === "function" ? globalThis.gc : null,
    memoryUsage = () => process.memoryUsage(),
    now = () => Date.now(),
    setTimer = setTimeout,
    clearTimer = clearTimeout
  } = options;

  // Declared repair actions. Each must be explicitly non-destructive,
  // reversible and scoped, otherwise it is refused.
  const actions = repairActions || {
    free_memory: {
      destructive: false, reversible: true, scope: "process_memory",
      available: () => typeof gc === "function",
      run: async () => { gc(); }
    }
  };
  const repairMap = { resources: "free_memory" };

  const checks = {};
  const state = new Map();
  const metrics = { cycles: 0, alerts: 0, recoveries: 0, repairAttempts: 0, repairsRun: 0, repairsRefused: 0 };
  let running = false;
  let stopped = true;
  let timer = null;
  let inflight = null;
  let failureStreak = 0;
  let lastCycleAt = null;

  const register = (name, fn) => { checks[name] = fn; state.set(name, { ok: null, failures: 0, alerted: false, detail: null, since: null }); };

  register("readiness", async () => {
    const url = typeof readyUrl === "function" ? readyUrl() : readyUrl;
    if (!url) return { skipped: true, detail: "not_configured" };
    const result = await timedFetch(fetchImpl, url, timeoutMs);
    result.ok = result.status >= 200 && result.status < 300;
    result.detail = "http_" + result.status;
    lastLatency = result.ms;
    return result;
  });
  let lastLatency = null;
  register("latency", async () => {
    if (lastLatency == null) return { skipped: true, detail: "no_sample" };
    return { ok: lastLatency <= latencyThresholdMs, ms: lastLatency, detail: lastLatency + "ms/limit " + latencyThresholdMs + "ms" };
  });
  register("database", async () => {
    if (!database || typeof database.healthCheck !== "function") return { skipped: true, detail: "not_configured" };
    return { ok: Boolean(await database.healthCheck()), detail: "healthCheck" };
  });
  register("media", async () => {
    if (!mediaUrl) return { skipped: true, detail: "not_configured" };
    const result = await timedFetch(fetchImpl, mediaUrl, timeoutMs);
    result.ok = result.status >= 200 && result.status < 300;
    result.detail = "http_" + result.status;
    return result;
  });
  register("resources", async () => {
    const usage = memoryUsage();
    return { ok: usage.heapUsed <= heapThresholdBytes, detail: "heapUsed=" + usage.heapUsed + "/limit " + heapThresholdBytes };
  });

  async function attemptRepair(name) {
    const id = repairMap[name];
    const action = id && actions[id];
    if (!action) return;
    const declared = action.destructive === false && action.reversible === true &&
      typeof action.scope === "string" && action.scope && typeof action.run === "function";
    if (!declared) {
      metrics.repairsRefused += 1;
      await audit?.record("repair.refused", { check: name, action: id, reason: "not_declared_safe" });
      return;
    }
    if (typeof action.available === "function" && !action.available()) {
      await audit?.record("repair.skipped", { check: name, action: id, reason: "unavailable" });
      return;
    }
    if (metrics.repairAttempts >= maxRepairAttempts) {
      await audit?.record("repair.skipped", { check: name, action: id, reason: "attempt_cap_reached", cap: maxRepairAttempts });
      return;
    }
    metrics.repairAttempts += 1;
    try {
      await action.run();
      metrics.repairsRun += 1;
      await audit?.record("repair.ran", { check: name, action: id, scope: action.scope, attempt: metrics.repairAttempts });
    } catch (error) {
      await audit?.record("repair.failed", { check: name, action: id, error: error?.name || "Error" });
    }
  }

  async function runCycle() {
    if (running) return { skipped: "already_running" };
    running = true;
    try {
      metrics.cycles += 1;
      let anyFailed = false;
      for (const [name, fn] of Object.entries(checks)) {
        const entry = state.get(name);
        let result;
        try { result = await fn(); } catch (error) {
          result = { ok: false, detail: error?.name === "TimeoutError" ? "timeout" : (error?.name || "Error") };
        }
        if (result.skipped) { entry.ok = null; entry.detail = result.detail; continue; }
        entry.detail = result.detail || null;
        if (result.ok) {
          entry.ok = true;
          if (entry.alerted) {
            entry.alerted = false;
            metrics.recoveries += 1;
            const event = { check: name, downSince: entry.since, failures: entry.failures };
            await audit?.record("recovery", event);
            try { await onRecovery({ check: name, ...event }); } catch { /* notifier errors must not break monitoring */ }
          }
          entry.failures = 0; entry.since = null;
        } else {
          anyFailed = true;
          entry.ok = false;
          entry.failures += 1;
          entry.since ??= new Date(now()).toISOString();
          if (!entry.alerted) {
            entry.alerted = true;
            metrics.alerts += 1;
            const event = { check: name, detail: entry.detail };
            await audit?.record("alert", event);
            try { await onAlert({ check: name, ...event }); } catch { /* ignore */ }
          }
          await attemptRepair(name);
        }
      }
      failureStreak = anyFailed ? failureStreak + 1 : 0;
      lastCycleAt = new Date(now()).toISOString();
      return { anyFailed };
    } finally { running = false; }
  }

  function nextDelay() {
    return failureStreak === 0 ? intervalMs : Math.min(maxBackoffMs, intervalMs * 2 ** Math.min(failureStreak, 20));
  }

  function schedule() {
    if (stopped) return;
    timer = setTimer(() => {
      inflight = runCycle().catch(() => {}).finally(() => { inflight = null; schedule(); });
    }, nextDelay());
    timer?.unref?.();
  }

  return {
    runCycle,
    nextDelay,
    start() {
      if (!stopped) return;
      stopped = false;
      audit?.record("monitor.started", { intervalMs, durableAudit: audit.durableAudit });
      inflight = runCycle().catch(() => {}).finally(() => { inflight = null; schedule(); });
    },
    async stop() {
      if (!stopped) audit?.record("monitor.stopped", {});
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
      if (inflight) await inflight;
      await audit?.flush?.();
    },
    status() {
      return {
        running: !stopped,
        lastCycleAt,
        failureStreak,
        nextDelayMs: nextDelay(),
        durableAudit: audit ? audit.durableAudit : false,
        checks: Object.fromEntries([...state].map(([name, s]) => [name, { ok: s.ok, failures: s.failures, alerted: s.alerted, detail: s.detail }])),
        repairs: { attempts: metrics.repairAttempts, cap: maxRepairAttempts, ran: metrics.repairsRun, refused: metrics.repairsRefused }
      };
    },
    metricsText() {
      const lines = [];
      const add = (name, value, labels = "") => lines.push(`barq_guardian_${name}${labels} ${value}`);
      add("cycles_total", metrics.cycles);
      add("alerts_total", metrics.alerts);
      add("recoveries_total", metrics.recoveries);
      add("repair_attempts_total", metrics.repairAttempts);
      add("durable_audit", audit?.durableAudit ? 1 : 0);
      for (const [name, s] of state) add("check_ok", s.ok === null ? -1 : s.ok ? 1 : 0, `{check="${name}"}`);
      return lines.join("\n") + "\n";
    }
  };
}

export function createGuardianMonitorFromEnv(env, extra = {}) {
  const audit = extra.audit || createGuardianAuditLog(env);
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  return createGuardianMonitor({
    readyUrl: extra.readyUrl ?? (env.BARQ_API_HEALTH_URL || ""),
    mediaUrl: env.BARQ_MEDIA_HEALTH_URL || "",
    database: extra.database || null,
    intervalMs: num(env.BARQ_GUARDIAN_INTERVAL_MS, 30_000),
    audit,
    onAlert: extra.onAlert,
    onRecovery: extra.onRecovery,
    ...extra.overrides
  });
}

export function authorizeGuardianStatus(request, token) {
  if (typeof token !== "string" || token.length < 16) return "disabled";
  const header = request.headers.get("authorization") || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : (request.headers.get("x-guardian-token") || "");
  if (supplied.length !== token.length) return "denied";
  let diff = 0;
  for (let i = 0; i < token.length; i += 1) diff |= supplied.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0 ? "ok" : "denied";
}
