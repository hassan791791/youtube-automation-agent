function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      let database = "not_configured";
      if (env.DB) {
        try {
          await env.DB.prepare("SELECT 1 AS ok").first();
          database = "connected";
        } catch {
          database = "unavailable";
        }
      }

      return json({
        service: "youtube-automation-agent-control",
        status: database === "unavailable" ? "degraded" : "ready",
        database
      }, database === "unavailable" ? 503 : 200);
    }

    return json({
      error: "NOT_IMPLEMENTED",
      message: "Freebuff runtime scaffold is ready; application routes have not been ported yet."
    }, 501);
  }
};
