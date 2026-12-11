// Pure Guardian internal HTTP handler: no database or network dependencies, so it is unit-testable.
import { authorizeGuardianStatus } from "./guardian_monitor.js";

export function handleGuardianInternal(request, monitor, token) {
  const path = new URL(request.url).pathname;
  if (path !== "/internal/guardian/status" && path !== "/internal/guardian/metrics") return null;
  const json = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
  if (!monitor) return json(404, { error: "not_found" });
  const auth = authorizeGuardianStatus(request, token);
  if (auth === "disabled") return json(404, { error: "not_found" });
  if (auth !== "ok") return json(401, { error: "unauthorized" });
  if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
  if (path.endsWith("/metrics")) {
    return new Response(monitor.metricsText(), {
      status: 200, headers: { "Content-Type": "text/plain; version=0.0.4", "Cache-Control": "no-store" }
    });
  }
  return json(200, monitor.status());
}
