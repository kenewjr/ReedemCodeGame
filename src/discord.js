async function discordFailure(res) {
  if (res.status === 429) {
    const body = await res.json().catch(() => ({}));
    const delays = [body?.retry_after, res.headers.get("Retry-After"), res.headers.get("X-RateLimit-Reset-After")]
      .map(Number).filter(n => Number.isFinite(n) && n > 0);
    const retryAfterMs = Math.ceil((delays.length ? Math.max(...delays) : 5) * 1000);
    return { ok: false, retryable: true, retryAfterMs, global: body?.global === true || res.headers.get("X-RateLimit-Global") === "true",
      error: `Rate limited by Discord. Retry after ${retryAfterMs}ms` };
  }
  return { ok: false, retryable: res.status === 408 || res.status >= 500, error: `Discord HTTP ${res.status}` };
}

export async function sendDiscordWebhook(webhookUrl, contentOrPayload, options = {}) {
  if (!webhookUrl || !webhookUrl.startsWith("http")) {
    return { ok: false, error: "Invalid or empty Webhook URL. Please check Webhook settings." };
  }

  try {
    const url = new URL(webhookUrl);
    url.searchParams.set("wait", "true"); // Ensures Discord returns message object with id

    let payload = {};
    if (typeof contentOrPayload === "object" && contentOrPayload !== null) {
      payload = { ...contentOrPayload };
    } else {
      payload = { content: String(contentOrPayload || "") };
    }

    if (options.username && options.username.trim()) {
      payload.username = options.username.trim();
    }
    if (options.avatarUrl && options.avatarUrl.trim()) {
      payload.avatar_url = options.avatarUrl.trim();
    }

    const res = await fetch(url.toString(), {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) return await discordFailure(res);
    // A successful POST must not be repeated just because its receipt was unreadable.
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    return { ok: true, messageId: data?.id || "" };
  } catch (err) {
    return { ok: false, retryable: true, error: `Discord request failed: ${err.name}` };
  }
}

export async function publishDiscordMessage(channelId, messageId, botToken) {
  const cleanToken = String(botToken || "").trim().replace(/^Bot\s+/i, "");
  if (!cleanToken || !channelId || !messageId) {
    return { ok: false, skipped: true, reason: "No bot token or channel details for auto-publish" };
  }

  try {
    const res = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages/${messageId}/crosspost`, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: {
        "Authorization": `Bot ${cleanToken}`,
        "Content-Type": "application/json"
      }
    });
    if (!res.ok) return await discordFailure(res);
    return { ok: true };
  } catch (err) {
    return { ok: false, retryable: true, error: `Crosspost failed: ${err.name}` };
  }
}
