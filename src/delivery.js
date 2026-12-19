import { getDbClient, hasDelivered, recordDelivery, allowsGame, addLog } from "./db.js";
import { sendDiscordWebhook, publishDiscordMessage } from "./discord.js";
import { renderMessage, renderDiscordEmbed, formatTags } from "./template.js";

export async function queueStatus() {
  const db = getDbClient();
  const counts = { pending: 0, sending: 0, retry: 0, failed: 0 };
  for (const row of (await db.execute("SELECT state, COUNT(*) AS n FROM delivery_queue GROUP BY state")).rows) {
    counts[row.state] = Number(row.n);
  }
  const { rows } = await db.execute(`SELECT game, code, event_type, state, attempts, due, error,
    CASE WHEN message_id='' THEN 'Webhook' ELSE 'Crosspost' END AS stage
    FROM delivery_queue WHERE state IN ('retry','failed') ORDER BY id DESC LIMIT 50`);
  return { counts, items: rows };
}

const MAX_ATTEMPTS = 5;
const CROSSPOST_GAP_MS = 10_000;
const cooldown = (scope, until) => ({
  sql: `INSERT INTO discord_cooldowns VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET until_ms=max(until_ms, excluded.until_ms)`,
  args: [scope, until]
});
let busy = false;

// Store only identifiers. Resolve current credentials and game permissions at dispatch.
export async function drainQueue(config) {
  const result = { sent: 0, errors: [] };
  if (busy) return result;
  busy = true;
  try {
    const db = getDbClient();
    const channels = Object.fromEntries((config.webhooks || []).map(h => [h.id, `crosspost:${h.channelId}`]));
    const { rows } = await db.execute({
      sql: `SELECT q.*, c.value AS channel_scope FROM delivery_queue q
            LEFT JOIN json_each(?) c ON q.message_id <> '' AND c.key=q.webhook_id
            WHERE q.state IN ('pending','retry','sending') AND q.due <= ?
            AND NOT EXISTS (SELECT 1 FROM discord_cooldowns WHERE scope IN ('*',q.webhook_id,c.value) AND until_ms > ?)
            ORDER BY q.id LIMIT 50`, args: [JSON.stringify(channels), Date.now(), Date.now()]
    });
    const blocked = new Set();
    const last = new Map(rows.filter(j => !j.message_id).map(j => [JSON.stringify([j.webhook_id, j.game]), j.id]));
    for (const job of rows) {
      const { id, game, code, webhook_id: hookId, event_type: event } = job;
      if (blocked.has(hookId) || blocked.has(job.channel_scope)) continue;
      // Expired sending leases are recoverable after a crash. Claim one job at a time.
      const claim = await db.execute({
        sql: `UPDATE delivery_queue SET state='sending', due=? WHERE id=? AND state=? AND due=?`,
        args: [Date.now() + 60000, id, job.state, job.due]
      });
      if (!claim.rowsAffected) continue;
      const hook = config.webhooks?.find(h => h.id === hookId);
      const remove = { sql: "DELETE FROM delivery_queue WHERE id=?", args: [id] };
      const key = [game, code, hookId, event];
      if (!job.message_id && await hasDelivered(...key)) {
        await db.execute(remove);
        continue;
      }
      const record = (await db.execute({ sql: "SELECT * FROM codes WHERE game=? AND code=?", args: [game, code] })).rows[0];
      const forceSend = event.startsWith("force_send:");
      let response;
      if (!hook?.enabled || !hook.url || !allowsGame(hook, game) || (!forceSend && config.games?.[game]?.enabled === false)) {
        response = { error: "Destination disabled or removed" };
      } else if (!record || (!forceSend && (event === "expired_code") !== (record.status === "expired"))) {
        response = { error: "Code removed or status changed" };
      } else if (job.message_id) {
        response = hook.autoPublish && hook.channelId && config.discordBotToken
          ? await publishDiscordMessage(hook.channelId, job.message_id, config.discordBotToken)
          : { error: "Crosspost disabled" };
      } else {
        const tags = last.get(JSON.stringify([hookId, game])) === id ? formatTags(hook.rolesToTag, hook.usersToTag) : "";
        const payload = hook.customMessage?.trim() ? { content: renderMessage(hook.customMessage, record, tags) }
          : renderDiscordEmbed(record, tags);
        response = await sendDiscordWebhook(hook.url, payload, hook);
      }
      if (response.ok) {
        if (job.message_id) {
          blocked.add(job.channel_scope);
          await db.batch([remove, cooldown(job.channel_scope, Date.now() + CROSSPOST_GAP_MS)], "write");
          await addLog("INFO", "AUTO_PUBLISH", `Crossposted ${code} to ${hookId}`);
        } else {
          const publish = hook.autoPublish && config.discordBotToken && hook.channelId && response.messageId;
          const transition = publish ? {
            sql: `UPDATE delivery_queue SET message_id=?, attempts=0, state='pending', due=0, error='' WHERE id=?`,
            args: [response.messageId, id]
          } : remove;
          await recordDelivery(...key, response.messageId, "", transition);
          result.sent++;
          await addLog("INFO", "WEBHOOK_SENT", `Delivered ${code} to ${hookId}`);
        }
        continue;
      }
      // Discord throttling is a scheduled wait, not a failed delivery attempt.
      const attempts = job.attempts + (response.retryAfterMs && job.message_id ? 0 : 1);
      const state = response.retryable && attempts < MAX_ATTEMPTS ? "retry" : "failed";
      const due = Date.now() + (response.retryAfterMs || 5000 * 2 ** (attempts - 1));
      const updates = [{ sql: `UPDATE delivery_queue SET state=?, attempts=?, due=?, error=? WHERE id=?`,
        args: [state, attempts, due, response.error, id] }];
      if (response.retryAfterMs) {
        const scope = job.channel_scope || hookId;
        blocked.add(scope);
        updates.push(cooldown(response.global ? "*" : scope, due));
      }
      await db.batch(updates, "write");
      const message = `${hookId} / ${code} (${state}): ${response.error}`;
      result.errors.push(message);
      await addLog(state === "failed" ? "ERROR" : "WARN", job.message_id ? "AUTO_PUBLISH_FAILED" : "WEBHOOK_FAILED", message);
      if (response.global) break;
    }
    return result;
  } finally {
    busy = false;
  }
}
