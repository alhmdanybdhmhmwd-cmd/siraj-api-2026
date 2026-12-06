export async function probeBarqApiReadiness(env, fetchImpl = fetch) {
  const configured = typeof env?.BARQ_API_HEALTH_URL === "string" ? env.BARQ_API_HEALTH_URL.trim() : "";
  if (!configured) return { status: "unknown", confidence: "none", reasonCode: "barq_api_health_url_missing" };
  let url;
  try { url = new URL(configured); } catch {
    return { status: "unknown", confidence: "none", reasonCode: "barq_api_health_url_invalid" };
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      host === "localhost" || host.endsWith(".localhost") || host.endsWith(".railway.app") ||
      host === "127.0.0.1" || host === "::1" || !url.pathname.endsWith("/health/ready")) {
    return { status: "unknown", confidence: "none", reasonCode: "barq_api_health_url_not_allowed" };
  }
  try {
    const response = await fetchImpl(url.toString(), {
      method: "GET", headers: { Accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(5000)
    });
    const statusCode = Number(response?.status);
    return {
      status: response?.ok === true && statusCode === 200 ? "healthy"
        : statusCode >= 500 ? "down" : "degraded",
      confidence: Number.isInteger(statusCode) ? "high" : "none",
      reasonCode: Number.isInteger(statusCode) ? "barq_api_readiness_http_" + statusCode
        : "barq_api_readiness_invalid_response"
    };
  } catch (error) {
    return { status: "down", confidence: "medium",
      reasonCode: error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "barq_api_readiness_timeout" : "barq_api_readiness_unreachable" };
  }
}
