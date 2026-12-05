const RAILWAY_DOMAIN_SUFFIX = ".up.railway.app";

export async function probeRailwayReadiness(env, fetchImpl = fetch) {
  const domain = typeof env?.RAILWAY_PUBLIC_DOMAIN === "string"
    ? env.RAILWAY_PUBLIC_DOMAIN.trim().toLowerCase()
    : "";
  if (!domain) {
    return {
      source: "barq_api",
      status: "unknown",
      confidence: "none",
      reasonCode: "railway_public_domain_missing"
    };
  }

  let url;
  try {
    url = new URL("https://" + domain + "/health/ready");
  } catch {
    return {
      source: "barq_api",
      status: "unknown",
      confidence: "none",
      reasonCode: "railway_public_domain_invalid"
    };
  }
  if (url.protocol !== "https:" || url.hostname !== domain ||
      !url.hostname.endsWith(RAILWAY_DOMAIN_SUFFIX) ||
      url.username || url.password || url.port) {
    return {
      source: "barq_api",
      status: "unknown",
      confidence: "none",
      reasonCode: "railway_public_domain_not_allowed"
    };
  }

  try {
    const response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000)
    });
    const statusCode = Number(response?.status);
    const healthy = response?.ok === true && statusCode === 200;
    return {
      source: "barq_api",
      status: healthy ? "healthy" : statusCode >= 500 ? "down" : "degraded",
      confidence: Number.isInteger(statusCode) ? "high" : "none",
      reasonCode: Number.isInteger(statusCode)
        ? "railway_readiness_http_" + statusCode
        : "railway_readiness_invalid_response"
    };
  } catch (error) {
    return {
      source: "barq_api",
      status: "down",
      confidence: "medium",
      reasonCode: error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "railway_readiness_timeout"
        : "railway_readiness_unreachable"
    };
  }
}
