import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Set isolated DB path for testing
const testDir = fs.mkdtempSync(join(tmpdir(), "relay-suite-"));
process.env.TEST_DB_PATH = pathToFileURL(join(testDir, "test.sqlite")).href.slice(5);

import { 
  initDb, 
  saveCodeCandidate, 
  getCodeRecords, 
  getCodeCounts, 
  allowsGame,
  runAutoExpiryCleanup,
  deleteExpiredCodes,
  upsertSourceHealth,
  getAllSourceHealth,
  deleteSourceHealth,
  addLog,
  getSystemLogs
} from "./src/db.js";

import { 
  trimDuplicateCode, 
  detectCodeType, 
  parseHoyoCodesJson, 
  parseFandomWikitext, 
  parseHtmlCheerio,
  isValidCode,
  cleanRewards,
  isInstructionalReward,
  formatServer,
  formatExpiry
} from "./src/parser.js";

import { renderMessage, renderDiscordEmbed, formatTags, formatRewards } from "./src/template.js";
import { sendDiscordWebhook, publishDiscordMessage } from "./src/discord.js";
import { GAME_REGISTRY } from "./src/games/registry.js";
import { SOURCES } from "./src/sources.js";
import { DEFAULT_CONFIG, loadConfig } from "./src/state.js";
// Import only after TEST_DB_PATH is set: static ESM imports run before assignments.
const { checkRateLimit, isValidChannelId, runPoll } = await import("./server.js");

test("Zenless Zone Zero - Registry, Sources & Legacy Config Migration", () => {
  assert.equal(GAME_REGISTRY.zzz.name, "Zenless Zone Zero");
  assert.equal(GAME_REGISTRY.zzz.hasWebRedemption, true);
  assert.equal(DEFAULT_CONFIG.games.zzz.enabled, true);
  assert.equal(loadConfig().games.zzz.enabled, true);

  const zzzSources = SOURCES.filter(source => source.game === "zzz");
  assert.equal(zzzSources.length, 9);
  assert.ok(zzzSources.some(source => source.url.includes("game=nap")));
  assert.ok(zzzSources.some(source => source.type === "fandom-wikitext"));
});

test("Database Layer - Async Init & 3-Tier Lifecycle", async () => {
  await initDb();
  const codeId = `HSRTEST_${Date.now()}`;

  // 1. Insert initial candidate -> unconfirmed
  const cand1 = {
    game: "hsr",
    code: codeId,
    status: "unconfirmed",
    codeType: "livestream",
    server: "All",
    rewards: "Stellar Jade*100",
    notes: "Initial test discovery",
    sources: ["source-1"]
  };

  const { record: rec1, eventType: evt1 } = await saveCodeCandidate(cand1);
  assert.equal(rec1.status, "unconfirmed");
  assert.equal(rec1.code_type, "livestream");
  assert.equal(rec1.verified_count, 1);
  assert.equal(evt1, "new_code");

  // 2. Second source confirms -> upgrades to active
  const cand2 = {
    game: "hsr",
    code: codeId,
    status: "active",
    rewards: "Stellar Jade*100; Credit*50000",
    sources: ["source-2"]
  };

  const { record: rec2 } = await saveCodeCandidate(cand2);
  assert.equal(rec2.status, "active");
  assert.equal(rec2.verified_count, 2);
  assert.equal(rec2.rewards, "Stellar Jade*100, Credit*50000"); // Smart enrichment preserved & normalized
});

test("Database Layer - Pagination & Counts Query", async () => {
  await initDb();
  const prefix = `PAG_${Date.now()}`;

  // Insert 3 codes across games
  await saveCodeCandidate({ game: "genshin", code: `${prefix}_1`, status: "active", codeType: "redeem" });
  await saveCodeCandidate({ game: "genshin", code: `${prefix}_2`, status: "expired", codeType: "patch" });
  await saveCodeCandidate({ game: "wuwa", code: `${prefix}_3`, status: "active", codeType: "anniversary" });

  const paginated = await getCodeRecords({ game: "genshin", limit: 1, offset: 0 });
  assert.equal(paginated.rows.length, 1);
  assert.ok(paginated.total >= 2);

  const counts = await getCodeCounts();
  assert.ok(counts.total >= 3);
  assert.ok(counts.byGame.genshin.total >= 2);
  assert.ok(counts.byGame.wuwa.total >= 1);
});

test("Database Layer - Auto Expiry Cleanup Pipeline", async () => {
  await initDb();

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  const expiredCode = `EXP_${Date.now()}`;

  await saveCodeCandidate({
    game: "endfield",
    code: expiredCode,
    status: "active",
    expires: yesterday
  });

  const cleanup = await runAutoExpiryCleanup();
  assert.ok(cleanup.expiredByDate >= 0);

  const res = await getCodeRecords({ game: "endfield" });
  const found = res.rows.find(r => r.code === expiredCode);
  assert.equal(found.status, "expired");
  assert.ok(found.notes.includes("Auto-expired"));
});

test("Parser - Duplicate Trimmer & CodeType Detection", () => {
  assert.equal(trimDuplicateCode("NTEFUNGAMENTEFUNGAME"), "NTEFUNGAME");
  assert.equal(trimDuplicateCode("STARRAILGIFT"), "STARRAILGIFT");

  assert.equal(detectCodeType("CODE1", "Special Anniversary Stream"), "anniversary");
  assert.equal(detectCodeType("CODE2", "Version 2.4 Livestream Code"), "livestream");
  assert.equal(detectCodeType("CODE3", "Patch 1.2 Notes Code"), "patch");
  assert.equal(detectCodeType("CODE4", "Generic code"), "redeem");
});

test("Parser - HoyoCodes JSON API Extractor", () => {
  const sampleJson = {
    codes: [
      { id: 1, code: "ONTOSNEZHNAYA", status: "OK", game: "genshin", rewards: "Primogem*100" },
      { id: 2, code: "CODEA;CODEB", status: "OK", game: "genshin", rewards: "Mora*50000" }
    ]
  };

  const parsed = parseHoyoCodesJson("genshin", sampleJson, "https://hoyo-codes.seria.moe/codes?game=genshin");
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].code, "ONTOSNEZHNAYA");
  assert.equal(parsed[1].code, "CODEA");
  assert.equal(parsed[2].code, "CODEB");
});

test("Parser - Fandom Wikitext (Genshin Expired section, HSR indefinite expiry, & WuWa Wikitable)", () => {
  const genshinWikitext = `
==Active Codes==
{{Code Row<!--
    -->|ActiveGenshin123|G<!--
    -->|Primogem*100<!--
    -->|2026-07-31|2026-08-03<!--
-->}}

==Expired Codes==
{{Code Row<!--
    -->|OldGenshin456|G<!--
    -->|Primogem*50<!--
    -->|2025-01-01|2025-01-02<!--
-->}}
  `;

  const parsedGenshin = parseFandomWikitext("genshin", genshinWikitext, "https://genshin-impact.fandom.com");
  assert.equal(parsedGenshin.length, 2);
  assert.equal(parsedGenshin[0].code, "ACTIVEGENSHIN123");
  assert.equal(parsedGenshin[0].status, "active");
  assert.equal(parsedGenshin[0].server, "Global");
  assert.equal(parsedGenshin[0].expires, "2026-08-03 (Expired)");
  assert.equal(parsedGenshin[1].code, "OLDGENSHIN456");
  assert.equal(parsedGenshin[1].status, "expired");
  assert.equal(parsedGenshin[1].server, "Global");
  assert.equal(parsedGenshin[1].expires, "2025-01-02 (Expired)");

  const hsrWikitext = `
<!--active-->
{{Redemption Code Row|YAJQ2TR6ZY2P|ref=|A|{{Item List|Stellar Jade*100;Refined Aether*4|mode=br}}|2026-08-14|2026-08-15}}
{{Redemption Code Row|OMEGA|ref=|A|{{Item List|Stellar Jade*60;Fuel*1|mode=br}}|2025-11-07|indef}}
  `;
  const parsedHsr = parseFandomWikitext("hsr", hsrWikitext, "https://honkai-star-rail.fandom.com");
  assert.equal(parsedHsr.length, 2);
  assert.equal(parsedHsr[0].code, "YAJQ2TR6ZY2P");
  assert.equal(parsedHsr[0].server, "All");
  assert.ok(parsedHsr[0].expires.startsWith("2026-08-15"));
  assert.equal(parsedHsr[1].code, "OMEGA");
  assert.equal(parsedHsr[1].server, "All");
  assert.equal(parsedHsr[1].expires, "Permanent");

  const wuwaWikitext = `
===Active===
{| class="wikitable"
|-
|<code>WUTHERINGGIFT</code>||All||{{Card List|Astrite*50|delim=;}}
| Valid until: Unknown
|}
  `;
  const parsedWuwa = parseFandomWikitext("wuwa", wuwaWikitext, "https://wutheringwaves.fandom.com");
  assert.equal(parsedWuwa.length, 1);
  assert.equal(parsedWuwa[0].code, "WUTHERINGGIFT");
  assert.equal(parsedWuwa[0].rewards, "Astrite*50");
  assert.equal(parsedWuwa[0].expires, "Unknown");

  const zzzWikitext = `
<!--active-->
{{Redemption Code Row|ZENLESSGIFT|ref=|A|{{Item List|Polychrome*50;Official Investigator Log*2|mode=br}}|2024-07-04|indef}}
{{Redemption Code Row|ZZZ31REMIELLE|ref=|G|{{Item List|Polychrome*60;Denny*6,666|mode=br}}|2026-07-17|unknown}}
  `;
  const parsedZzz = parseFandomWikitext("zzz", zzzWikitext, "https://zenless-zone-zero.fandom.com");
  assert.equal(parsedZzz.length, 2);
  assert.equal(parsedZzz[0].code, "ZENLESSGIFT");
  assert.equal(parsedZzz[0].server, "All");
  assert.equal(parsedZzz[0].rewards, "Polychrome*50, Official Investigator Log*2");
  assert.equal(parsedZzz[0].expires, "Permanent");
  assert.equal(parsedZzz[0].notes, "Fandom ZZZ Wiki");
  assert.equal(parsedZzz[1].server, "Global");
});

test("Parser - Server and Expiry Formatting Helpers", () => {
  // 1. Server formatting
  assert.equal(formatServer("G"), "Global");
  assert.equal(formatServer("G<!-- -->"), "Global");
  assert.equal(formatServer("A"), "All");
  assert.equal(formatServer("ALL"), "All");
  assert.equal(formatServer("CN"), "China");
  assert.equal(formatServer("SEA"), "Southeast Asia");
  assert.equal(formatServer("SAR"), "TW / HK / MO");
  assert.equal(formatServer(""), "All");

  // 2. Expiry formatting
  assert.equal(formatExpiry("indef"), "Permanent");
  assert.equal(formatExpiry("indefinite"), "Permanent");
  assert.equal(formatExpiry("indef Code Row/Footer ==Mail== Mail/Reward - Code Redeemed"), "Permanent");
  assert.equal(formatExpiry("exp"), "Expired");
  assert.equal(formatExpiry("unknown"), "Unknown");
  assert.equal(formatExpiry("2026-08-03<!--\n-->}}\n{{Code Row<!--\n-->"), "2026-08-03 (Expired)");
  assert.equal(formatExpiry("2099/12/31"), "2099-12-31");
  assert.equal(formatExpiry("December 31, 2099 08:59 (PT)"), "2099-12-31");
});

test("Parser - Cheerio Selector HTML Extractor", () => {
  const sampleHtml = `
    <html>
      <body>
        <h2>Active Redeem Codes</h2>
        <table>
          <tr><td><code>ENDFIELD2026</code></td><td>100 Orundum</td></tr>
        </table>
      </body>
    </html>
  `;

  const parsed = parseHtmlCheerio("endfield", sampleHtml, "https://game8.co/endfield");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].code, "ENDFIELD2026");
  assert.equal(parsed[0].status, "active");
});

test("Discord Embed Generator & Missing Web Redemption Handling", () => {
  assert.equal(formatTags([], []), "");
  assert.equal(formatTags(["123"], ["456"]), "<@&123> <@456>");

  // 1. Genshin has web redemption -> includes Redeem Link field
  const embedGenshin = renderDiscordEmbed({ game: "genshin", code: "GENSHIN123", rewards: "Primogem*100" });
  assert.ok(embedGenshin.embeds[0].fields.some(f => f.name === "Redeem Link" && f.value.includes("https://genshin.hoyoverse.com/en/gift?code=GENSHIN123")));

  // 2. WuWa has NO web redemption -> Redeem Link field omitted
  const embedWuwa = renderDiscordEmbed({ game: "wuwa", code: "WUWA456", rewards: "Astrite*50" });
  assert.ok(!embedWuwa.embeds[0].fields.some(f => f.name === "Redeem Link"));

  // 3. Endfield has NO web redemption -> Redeem Link field omitted
  const embedEndfield = renderDiscordEmbed({ game: "endfield", code: "ENDFIELD789", rewards: "Orundum*500" });
  assert.ok(!embedEndfield.embeds[0].fields.some(f => f.name === "Redeem Link"));

  // 4. ZZZ has official web redemption -> includes official Redeem Link field
  const embedZzz = renderDiscordEmbed({ game: "zzz", code: "ZENLESSGIFT", rewards: "Polychrome*50" });
  assert.ok(embedZzz.embeds[0].fields.some(f => f.name === "Redeem Link" && f.value.includes("https://zenless.hoyoverse.com/redemption?code=ZENLESSGIFT")));
  assert.equal(embedZzz.embeds[0].color, 0xfacc15);
});

test("Circuit Breaker - Backoff State on 5 Consecutive Failures", async () => {
  await initDb();
  const testSource = {
    id: "failing-source-test-" + Date.now(),
    game: "hsr",
    url: "https://example.com/failing",
    type: "html-cheerio",
    enabled: true,
    lastStatus: "error",
    lastHttpStatus: 404,
    lastError: "HTTP 404 Not Found",
    lastCodesFound: 0
  };

  // Fail 5 times
  for (let i = 0; i < 5; i++) {
    await upsertSourceHealth(testSource);
  }

  const allHealth = await getAllSourceHealth();
  const target = allHealth.find(h => h.id === testSource.id);
  assert.ok(target);
  assert.equal(target.consecutive_failures, 5);
  assert.equal(target.circuit_breaker_active, 1);

  await deleteSourceHealth(testSource.id);
});

test("Discord Webhook - sendDiscordWebhook Payload Handling & Safety", async () => {
  // 1. Invalid Webhook URL handling
  const invalidRes = await sendDiscordWebhook("", "Hello");
  assert.equal(invalidRes.ok, false);
  assert.ok(invalidRes.error.includes("Invalid or empty Webhook URL"));

  // 2. Mock fetch test for string and embed object payload
  const originalFetch = globalThis.fetch;
  let lastBody = null;

  globalThis.fetch = async (url, opts) => {
    lastBody = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "msg_12345" })
    };
  };

  try {
    // String payload test
    const stringRes = await sendDiscordWebhook("https://discord.com/api/webhooks/test", "Test Text Content", { username: "Bot" });
    assert.equal(stringRes.ok, true);
    assert.equal(stringRes.messageId, "msg_12345");
    assert.equal(lastBody.content, "Test Text Content");
    assert.equal(lastBody.username, "Bot");

    // Object embed payload test
    const embedObj = renderDiscordEmbed({ game: "hsr", code: "TESTHSR100", rewards: "Stellar Jade*100" });
    const embedRes = await sendDiscordWebhook("https://discord.com/api/webhooks/test", embedObj);
    assert.equal(embedRes.ok, true);
    assert.ok(Array.isArray(lastBody.embeds));
    assert.ok(lastBody.embeds[0].title.includes("Honkai: Star Rail"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Template - Rewards Whitespace Gap Normalization", () => {
  const rawGapString = "・ Fons \n\n\n\n\n x10,000 \n\n ・ Beetle Coin \n\n\n x5,000";
  const formatted = formatRewards(rawGapString);
  assert.equal(formatted, "Fons x10,000, Beetle Coin x5,000");
});

test("Discord Crosspost - publishDiscordMessage Authorization Header & Token Normalization", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedHeaders = null;

  globalThis.fetch = async (url, opts) => {
    capturedUrl = url;
    capturedHeaders = opts.headers;
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "msg_crossposted" }),
      text: async () => ""
    };
  };

  try {
    // Test 1: Token passed WITH 'Bot ' prefix
    const resWithPrefix = await publishDiscordMessage("123456789012345678", "msg_100", "Bot token_abc123");
    assert.equal(resWithPrefix.ok, true);
    assert.equal(capturedUrl, "https://discord.com/api/v10/channels/123456789012345678/messages/msg_100/crosspost");
    assert.equal(capturedHeaders["Authorization"], "Bot token_abc123"); // Ensures NO double 'Bot Bot'

    // Test 2: Token passed WITHOUT 'Bot ' prefix
    const resWithoutPrefix = await publishDiscordMessage("123456789012345678", "msg_100", "token_abc123");
    assert.equal(resWithoutPrefix.ok, true);
    assert.equal(capturedHeaders["Authorization"], "Bot token_abc123");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Config Validation - Channel ID Format Enforcement", async () => {
  // Helper validation test
  assert.equal(isValidChannelId("discord announc"), false);
  assert.equal(isValidChannelId("abc1234567890"), false);
  assert.equal(isValidChannelId("12345"), false); // too short
  assert.equal(isValidChannelId("123456789012345678"), true); // 18-digit snowflake
  assert.equal(isValidChannelId("12345678901234567890"), true); // 20-digit snowflake
  assert.equal(isValidChannelId(""), true); // empty is permitted when auto-publish not configured
});

test("Auto-Publish Pipeline - Triggers Crosspost Only When Fully Configured", async () => {
  // If botToken, channelId, or messageId is missing, publishDiscordMessage should skip gracefully
  const resNoToken = await publishDiscordMessage("123456789012345678", "msg_100", "");
  assert.equal(resNoToken.ok, false);
  assert.equal(resNoToken.skipped, true);

  const resNoChannel = await publishDiscordMessage("", "msg_100", "token_xyz");
  assert.equal(resNoChannel.ok, false);
  assert.equal(resNoChannel.skipped, true);

  const resNoMessage = await publishDiscordMessage("123456789012345678", "", "token_xyz");
  assert.equal(resNoMessage.ok, false);
  assert.equal(resNoMessage.skipped, true);

  // Condition evaluation check: autoPublish && channelId && discordBotToken
  const evaluateAutoPublishCondition = (hook, configToken) => {
    return !!(hook.autoPublish && configToken && hook.channelId);
  };

  assert.equal(evaluateAutoPublishCondition({ autoPublish: true, channelId: "123456789012345678" }, "token"), true);
  assert.equal(evaluateAutoPublishCondition({ autoPublish: false, channelId: "123456789012345678" }, "token"), false);
  assert.equal(evaluateAutoPublishCondition({ autoPublish: true, channelId: "" }, "token"), false);
  assert.equal(evaluateAutoPublishCondition({ autoPublish: true, channelId: "123456789012345678" }, ""), false);
});

test("System Logging - AUTO_PUBLISH_FAILED Audit Logging on Crosspost Error", async () => {
  await initDb();
  const errorMsg = "Crosspost failed 404: Unknown Channel";

  // Simulate crosspost failure logging
  await addLog("WARN", "AUTO_PUBLISH_FAILED", `Failed to crosspost message msg_err: ${errorMsg}`);

  const logs = await getSystemLogs(20, "WARN");
  const failedLog = logs.find(l => l.category === "AUTO_PUBLISH_FAILED");
  assert.ok(failedLog);
  assert.ok(failedLog.message.includes(errorMsg));
});

test("HTTP Server - Compression & Cache-Control Headers", async () => {
  const { server } = await import("./server.js");
  await initDb();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    // 1. Test Brotli compression on static file (> 256B)
    const resBr = await fetch(`http://127.0.0.1:${port}/style.css`, {
      headers: { "Accept-Encoding": "br" }
    });
    assert.equal(resBr.status, 200);
    assert.equal(resBr.headers.get("content-encoding"), "br");
    assert.equal(resBr.headers.get("cache-control"), "no-cache, must-revalidate");

    // 2. Test export API endpoint
    const resExp = await fetch(`http://127.0.0.1:${port}/api/public/codes/export?status=active`);
    assert.equal(resExp.status, 200);
    assert.equal(resExp.headers.get("content-type"), "text/plain; charset=utf-8");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Webhook Game Scoping Filter - All Games vs Specific Games Matching", () => {
  const isGameAllowed = allowsGame;

  // Case 1: allGames = true -> allowed for all games
  assert.equal(isGameAllowed({ allGames: true, games: ["hsr"] }, "genshin"), true);

  // Case 2: allGames = false & games = ["hsr", "wuwa"] -> allowed only for hsr and wuwa
  assert.equal(isGameAllowed({ allGames: false, games: ["hsr", "wuwa"] }, "hsr"), true);
  assert.equal(isGameAllowed({ allGames: false, games: ["hsr", "wuwa"] }, "wuwa"), true);
  assert.equal(isGameAllowed({ allGames: false, games: ["hsr", "wuwa"] }, "genshin"), false);

  // An explicitly empty selection must not broadcast to every game.
  assert.equal(isGameAllowed({ allGames: false, games: [] }, "nte"), false);
});

test("Database Candidate Safety - Handles undefined/null optional fields without throwing", async () => {
  await initDb();
  const nullCode = `NULLSAFE_${Date.now()}`;

  const cand = {
    game: "nte",
    code: nullCode,
    status: null,
    codeType: undefined,
    server: null,
    rewards: null,
    expires: undefined,
    notes: null,
    sources: null
  };

  const { record, eventType } = await saveCodeCandidate(cand);
  assert.equal(record.code, nullCode);
  assert.equal(record.status, "unconfirmed");
  assert.equal(record.game, "nte");
  assert.equal(eventType, "new_code");
});

test("Database Performance - SQLite Indexes & Search Query Filtering", async () => {
  await initDb();
  const searchCode = `SEARCHTEST_${Date.now()}`;

  await saveCodeCandidate({
    game: "genshin",
    code: searchCode,
    status: "active",
    rewards: "Primogem*300"
  });

  const searchRes = await getCodeRecords({ game: "genshin", search: "Primogem*300" });
  assert.ok(searchRes.rows.some(r => r.code === searchCode));
});

test("Dynamic Poll Scheduler - Timer Reset Support", async () => {
  const { resetPollScheduler } = await import("./server.js");
  assert.equal(typeof resetPollScheduler, "function");
  // Ensure function executes without throwing
  resetPollScheduler(120);
  resetPollScheduler(60);
});

test("Batch Tagging - Tags Attached ONLY on Last Code of Webhook Batch", () => {
  const mockWebhook = {
    rolesToTag: ["111222333"],
    usersToTag: ["444555666"]
  };
  const batchRecords = [
    { game: "hsr", code: "CODE_1" },
    { game: "hsr", code: "CODE_2" },
    { game: "genshin", code: "CODE_3" }
  ];

  const totalItems = batchRecords.length;
  const outputs = batchRecords.map((rec, i) => {
    const isLast = (i === totalItems - 1);
    const tags = isLast ? formatTags(mockWebhook.rolesToTag, mockWebhook.usersToTag) : "";
    return renderDiscordEmbed(rec, tags);
  });

  // Code 1 & 2 (index 0 & 1): content (tags) omitted
  assert.equal(outputs[0].content, undefined);
  assert.equal(outputs[1].content, undefined);

  // Code 3 (index 2 - last code in batch): content contains role/user tags
  assert.equal(outputs[2].content, "<@&111222333> <@444555666>");
});

test("Manual Code Expiration API - POST /api/code-status & updateCodeStatus", async () => {
  await initDb();
  const { updateCodeStatus } = await import("./src/db.js");
  const testCode = `EXPIRETEST_${Date.now()}`;

  await saveCodeCandidate({
    game: "wuwa",
    code: testCode,
    status: "active"
  });

  const updated = await updateCodeStatus("wuwa", testCode, "expired");
  assert.equal(updated.status, "expired");

  const records = await getCodeRecords({ game: "wuwa", sort: "code", order: "asc" });
  assert.ok(Array.isArray(records.rows));
});

test("Delete Expired Codes - deleteExpiredCodes DB function", async () => {
  await initDb();
  const expCode1 = `DEL_EXP1_${Date.now()}`;
  const expCode2 = `DEL_EXP2_${Date.now()}`;

  await saveCodeCandidate({ game: "hsr", code: expCode1, status: "expired" });
  await saveCodeCandidate({ game: "genshin", code: expCode2, status: "expired" });

  const deletedHsr = await deleteExpiredCodes("hsr");
  assert.ok(deletedHsr >= 1);

  const resHsr = await getCodeRecords({ game: "hsr", status: "expired" });
  assert.ok(!resHsr.rows.some(r => r.code === expCode1));

  const deletedAll = await deleteExpiredCodes("all");
  assert.ok(deletedAll >= 0);
});

test("Expiry Date Sanitization - Corrupted expires_at strings cleared or normalized at write-time", async () => {
  await initDb();
  
  // Case A: Dirty date string with trailing braces "2026-07-31}}" gets normalized to "2026-07-31"
  const { record: recNormalized } = await saveCodeCandidate({
    game: "nte",
    code: `CORRUPT_EXP1_${Date.now()}`,
    status: "active",
    expires: "2026-07-31}}"
  });
  assert.equal(recNormalized.expires_at, "2026-07-31");

  // Case B: Completely unparseable corrupt string "invalid-date-braces-}}" gets reset to ""
  const { record: recCleared } = await saveCodeCandidate({
    game: "nte",
    code: `CORRUPT_EXP2_${Date.now()}`,
    status: "active",
    expires: "invalid-date-braces-}}"
  });
  assert.equal(recCleared.expires_at, "");

  // Auto-expiry cleanup should not get stuck or crash on empty expires_at
  const cleanup = await runAutoExpiryCleanup();
  assert.ok(typeof cleanup.expiredByDate === "number");
});

test("Parser & Template - Anti-Code Pollution & Quantity Multiplier Rejection", () => {
  // 1. Quantity multipliers & UI artifacts rejected as codes
  assert.equal(isValidCode("X100"), false);
  assert.equal(isValidCode("X120"), false);
  assert.equal(isValidCode("X4000"), false);
  assert.equal(isValidCode("X10000ADVENTURER"), false);
  assert.equal(isValidCode("X30000HERO"), false);
  assert.equal(isValidCode("X100MORA"), false);
  assert.equal(isValidCode("000NL"), false);
  assert.equal(isValidCode("13TH"), false);
  assert.equal(isValidCode("VG247"), false);
  assert.equal(isValidCode("COPIED"), false);
  assert.equal(isValidCode("REDEEM"), false);

  // 2. Reject multi-word / spaced strings (tutorial labels)
  assert.equal(isValidCode("GENSHIN IMPACT"), false);
  assert.equal(isValidCode("COGWHEEL BUTTON"), false);
  assert.equal(isValidCode("DAILY COMMISSIONS"), false);
  assert.equal(isValidCode("THREE DOTS"), false);
  assert.equal(isValidCode("REDEMPTION CODE"), false);
  assert.equal(isValidCode("WAKING OF THE WORLD PACK"), false);
  assert.equal(isValidCode("PART 1"), false);

  // 3. Reject guide vocabulary and character names from guide tables
  assert.equal(isValidCode("TIPS"), false);
  assert.equal(isValidCode("CAVERNS"), false);
  assert.equal(isValidCode("TIER"), false);
  assert.equal(isValidCode("SIMULATED"), false);
  assert.equal(isValidCode("APOCALYPTIC"), false);
  assert.equal(isValidCode("CURRENCY"), false);
  assert.equal(isValidCode("CHESTS"), false);
  assert.equal(isValidCode("QUESTS"), false);
  assert.equal(isValidCode("SHRINES"), false);
  assert.equal(isValidCode("WORSHIP STATUES"), false);
  assert.equal(isValidCode("HIMEKO"), false);
  assert.equal(isValidCode("AVENTURINE"), false);
  assert.equal(isValidCode("ROBIN"), false);
  assert.equal(isValidCode("TRAILBLAZER"), false);
  assert.equal(isValidCode("CAMELLYA"), false);
  assert.equal(isValidCode("JINHSI"), false);
  assert.equal(isValidCode("CHANGLI"), false);
  assert.equal(isValidCode("JIYAN"), false);
  assert.equal(isValidCode("ROVER"), false);
  assert.equal(isValidCode("BLADE"), false);
  assert.equal(isValidCode("RELEASE"), false);
  assert.equal(isValidCode("MAINTENANCE"), false);
  assert.equal(isValidCode("DOWNLOAD"), false);
  assert.equal(isValidCode("UMAMUSUME"), false);
  assert.equal(isValidCode("YU-GI"), false);

  // 4. Real codes accepted
  assert.equal(isValidCode("ZA9674JSAUPF"), true);
  assert.equal(isValidCode("GENSHIN51YT"), true);
  assert.equal(isValidCode("NTE0429"), true);
  assert.equal(isValidCode("STARRAILFATE2026"), true);
  assert.equal(isValidCode("WUTHERINGGIFT"), true);
  assert.equal(isValidCode("BURNINGSUN"), true);
  assert.equal(isValidCode("F5F4D3B2A2"), true);

  // 5. isInstructionalReward tests
  assert.equal(isInstructionalReward("Click on the icon on the left-hand top corner of the screen."), true);
  assert.equal(isInstructionalReward("Open the menu and press the on the left side of the screen."), true);
  assert.equal(isInstructionalReward("If you’re travelling across the world and come across any, be sure to open them!"), true);
  assert.equal(isInstructionalReward("Stellar Jade x100, Credit x50,000"), false);
  assert.equal(isInstructionalReward("160 Primogems, 20,000 Mora, 3 Hero's Wit"), false);

  // 6. cleanRewards strips code itself and UI text
  const dirtyRewards = "GENSHIN51YT, Copied ▶︎ Redeem Code Link, Brilliant Chrysanthemum x5, Mora x30000, Date Added: 08/13";
  const cleaned = cleanRewards(dirtyRewards, "GENSHIN51YT");
  assert.equal(cleaned, "Brilliant Chrysanthemum x5, Mora x30000");

  // 7. formatRewards strips code itself and handles asterisks
  const formatted = formatRewards("ZA9674JSAUPF, Stellar Jade*100, Credit*50000", "ZA9674JSAUPF");
  assert.equal(formatted, "Stellar Jade ×100, Credit ×50000");
  assert.ok(!formatted.includes("ZA9674JSAUPF"));

  // 8. renderDiscordEmbed excludes code from Rewards field
  const embed = renderDiscordEmbed({
    game: "genshin",
    code: "GENSHIN51YT",
    rewards: "GENSHIN51YT, Brilliant Chrysanthemum x5, Mora x30000"
  });
  const rewardsField = embed.embeds[0].fields.find(f => f.name === "Rewards");
  assert.equal(rewardsField.value, "Brilliant Chrysanthemum x5, Mora x30000");
  assert.ok(!rewardsField.value.includes("GENSHIN51YT"));
});

test("Parser - Cheerio HTML Table with Clipboard Input & Multipliers", () => {
  const sampleTableHtml = `
    <html>
      <body>
        <h2>Active Codes</h2>
        <table>
          <tr><th>Code</th><th>Rewards</th></tr>
          <tr>
            <td>
              <div class="a-clipboard__container">
                <input type="text" class="a-clipboard__textInput" value="ZA9674JSAUPF" readonly="">
                <button>Copied</button>
              </div>
              <a href="https://example.com/gift?code=ZA9674JSAUPF">▶︎ Redeem Code Link</a>
            </td>
            <td>
              <div>Stellar Jade x100</div>
              <div>Credit x50,000</div>
            </td>
          </tr>
        </table>
      </body>
    </html>
  `;

  const parsed = parseHtmlCheerio("hsr", sampleTableHtml, "https://game8.co/hsr");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].code, "ZA9674JSAUPF");
  assert.ok(!parsed[0].rewards.includes("ZA9674JSAUPF"));
  assert.ok(!parsed[0].rewards.includes("Copied"));
  assert.ok(parsed[0].rewards.includes("Stellar Jade x100"));
});

test("Parser - Cheerio Strictly Rejects How to Redeem and Guide Lists", () => {
  const guideHtml = `
    <html>
      <body>
        <h2>Active Codes</h2>
        <ul>
          <li><code>REALCODE2026</code> - 100 Stellar Jade</li>
        </ul>

        <h2>How to Redeem Codes</h2>
        <ol>
          <li><strong>Phone</strong> - Click on the icon on the left-hand top corner.</li>
          <li><strong>Three Dots</strong> - Click on the next to your name.</li>
          <li><strong>Redemption Code</strong> - Select the option.</li>
        </ol>

        <h2>Other Ways to Get Primogems</h2>
        <ul>
          <li><strong>Chests:</strong> If you're travelling across the world, open them.</li>
          <li><strong>Quests:</strong> Complete story and event quests.</li>
          <li><strong>Daily Commissions:</strong> Log in every day.</li>
        </ul>

        <h2>Character Tier List & Guides</h2>
        <table>
          <tr><th>Character</th><th>Role</th></tr>
          <tr><td>Himeko</td><td>Nova Banner</td></tr>
          <tr><td>Aventurine</td><td>Waveflair</td></tr>
        </table>
      </body>
    </html>
  `;

  const parsed = parseHtmlCheerio("hsr", guideHtml, "https://example.com/codes");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].code, "REALCODE2026");
  assert.equal(parsed[0].rewards, "100 Stellar Jade");
});

test("Parser - Zenless Zone Zero HTML Table", () => {
  const html = `
    <h2>Active Zenless Zone Zero Codes</h2>
    <table>
      <tr><th>Code</th><th>Rewards</th></tr>
      <tr><td><strong>ZZZTEST2026</strong></td><td>60 Polychrome, 6,666 Denny</td></tr>
    </table>
  `;
  const parsed = parseHtmlCheerio("zzz", html, "https://example.com/zenless-zone-zero-codes");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].game, "zzz");
  assert.equal(parsed[0].code, "ZZZTEST2026");
  assert.equal(parsed[0].rewards, "60 Polychrome, 6,666 Denny");
});

test("Restart preserves accepted manual codes in production mode", async () => {
  const { execFileSync } = await import("node:child_process");
  const cwd = fs.mkdtempSync(join(tmpdir(), "relay-db-"));
  try {
    const dbUrl = new URL("./src/db.js", import.meta.url).href;
    const script = `import { initDb, saveCodeCandidate, getDbClient } from ${JSON.stringify(dbUrl)};
      await initDb();
      for (const code of ["PAGZ89ABC", "EXPLORER99", "123ABCZXY"]) {
        await saveCodeCandidate({ game: "hsr", code, isManual: true, status: "active" });
      }
      await initDb();
      console.log((await getDbClient().execute("SELECT code FROM codes WHERE is_manual = 1")).rows.length);
      getDbClient().close();`;
    const count = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd, env: { ...process.env, TEST_DB_PATH: "" }, encoding: "utf8"
    });
    assert.equal(count.trim(), "3");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("Restart retains Permanent expiry", async () => {
  await initDb();
  const candidate = { game: "hsr", code: "ZXK93ABTQ", expires: "Permanent", discovered: "2026-07-01 UTC" };
  await saveCodeCandidate(candidate);
  await initDb();
  const { rows } = await getCodeRecords({ search: candidate.code });
  assert.equal(rows[0].expires_at, "Permanent");
});

test("Calendar validation rejects impossible expiry dates before storage", async () => {
  const { parseExpiryDate } = await import("./src/parser.js");
  for (const date of ["2027-02-29", "31/04/2027", "2028-13-01", "February 30, 2028"]) {
    assert.equal(parseExpiryDate(date), null, date);
  }
  assert.equal(parseExpiryDate("Expires: 2028-02-29"), "2028-02-29");
  assert.equal(parseExpiryDate("29/02/2028"), "2028-02-29");
  await initDb();
  const { record } = await saveCodeCandidate({ game: "hsr", code: "KL893XYQZ", expires: "2027-02-29" });
  assert.equal(record.expires_at, "");
});

test("Expired webhook never advertises a new redeem code", () => {
  const code = { game: "hsr", code: "QWX93KL7V2", status: "expired" };
  const embed = renderDiscordEmbed(code).embeds[0];
  assert.match(embed.title, /expired/i);
  assert.ok(!embed.fields.some(f => f.name === "Redeem Link"));
  assert.match(renderDiscordEmbed({ ...code, status: "active" }).embeds[0].title, /New Redeem Code/);
});

test("Poll resumes after a database error during setup", async t => {
  const { getDbClient } = await import("./src/db.js");
  await initDb();
  const db = getDbClient();
  const sources = SOURCES.splice(0);
  t.after(() => SOURCES.push(...sources));
  await db.execute("CREATE TEMP TRIGGER fail_poll BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, 'setup failed'); END");
  try {
    await runPoll();
  } finally {
    await db.execute("DROP TRIGGER fail_poll");
  }
  const before = (await db.execute("SELECT COUNT(*) AS n FROM runs")).rows[0].n;
  await runPoll();
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM runs")).rows[0].n, before + 1);
});

test("Poll reports failed sources instead of claiming success", async t => {
  const { getDbClient } = await import("./src/db.js");
  await initDb();
  const sources = SOURCES.splice(0, SOURCES.length, { ...SOURCES[0], id: "offline-test", enabled: true, game: "hsr" });
  const config = loadConfig();
  const games = config.games;
  config.games = { hsr: { enabled: true } };
  t.after(() => { SOURCES.splice(0, SOURCES.length, ...sources); config.games = games; });
  t.mock.method(globalThis, "fetch", async () => new Response("offline", { status: 503 }));
  await runPoll();
  const { rows } = await getDbClient().execute("SELECT status FROM runs ORDER BY id DESC LIMIT 1");
  assert.equal(rows[0].status, "error");
});

test("Poll timeout remains active while reading a slow response body", async t => {
  const { createServer } = await import("node:http");
  const { fetchWithBypass } = await import("./src/fetcher.js");
  const local = createServer((req, res) => {
    res.writeHead(200).flushHeaders();
    const timer = setTimeout(() => res.end("late"), 1000);
    res.on("close", () => clearTimeout(timer));
  });
  await new Promise(resolve => local.listen(0, "127.0.0.1", resolve));
  t.after(() => { local.close(); local.closeAllConnections(); });
  const response = await fetchWithBypass(`http://127.0.0.1:${local.address().port}`, { timeoutMs: 250 });
  await assert.rejects(response.text(), { name: /TimeoutError|AbortError/ });
});

test("Queue respects fractional Discord cooldowns and classifies failures", async t => {
  const responses = [
    Response.json({ retry_after: 2.75, global: true }, { status: 429, headers: { "Retry-After": "2" } }),
    new Response(null, { status: 503 }), new Response(null, { status: 404 }),
    new Response(null, { status: 204 })
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const send = () => sendDiscordWebhook("https://discord.invalid/test", "test");
  const limited = await send();
  assert.equal(limited.retryAfterMs, 2750);
  assert.equal(limited.global, true);
  assert.equal((await send()).retryable, true);
  assert.equal((await send()).retryable, false);
  assert.equal((await send()).ok, true);
});

const queueHook = { id: "fixture-hook", enabled: true, url: "https://discord.invalid/test", allGames: true };
const queueCode = code => ({ game: "hsr", code, status: "active" });

test("Queue persists once with candidate and rolls both back on failure", async () => {
  const { getDbClient } = await import("./src/db.js");
  await initDb();
  const db = getDbClient();
  const hooks = [queueHook, { ...queueHook, id: "none", allGames: false, games: [] }];
  await saveCodeCandidate(queueCode("QJH82KMA"), hooks);
  await saveCodeCandidate(queueCode("QJH82KMA"), hooks);
  const rows = (await db.execute("SELECT * FROM delivery_queue WHERE code='QJH82KMA'")).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "pending");
  assert.equal(rows[0].webhook_id, queueHook.id);
  assert.ok(!JSON.stringify(rows).includes(queueHook.url));
  await db.execute("CREATE TEMP TRIGGER stop_queue BEFORE INSERT ON delivery_queue BEGIN SELECT RAISE(ABORT, 'queue unavailable'); END");
  try {
    await assert.rejects(saveCodeCandidate(queueCode("QJH82KMB"), hooks), /queue unavailable/);
    assert.equal((await getCodeRecords({ search: "QJH82KMB" })).total, 0);
  } finally {
    await db.execute("DROP TRIGGER stop_queue");
    await db.execute("DELETE FROM delivery_queue WHERE code='QJH82KMA'");
  }
});

test("Queue survives restart, blocks the rate-limited hook and deduplicates success", async t => {
  const { getDbClient, hasDelivered } = await import("./src/db.js");
  const { drainQueue } = await import("./src/delivery.js");
  await initDb();
  const config = { webhooks: [queueHook] };
  for (const code of ["QJH82KMC", "QJH82KMD"]) await saveCodeCandidate(queueCode(code), config.webhooks);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 1
    ? Response.json({ retry_after: 60 }, { status: 429 }) : Response.json({ id: String(calls) }));
  await drainQueue(config);
  assert.equal(calls, 1);
  await initDb();
  await drainQueue(config);
  assert.equal(calls, 1);
  const db = getDbClient();
  await db.execute("DELETE FROM discord_cooldowns");
  await db.execute("UPDATE delivery_queue SET due=0");
  await Promise.all([drainQueue(config), drainQueue(config)]);
  await drainQueue(config);
  assert.equal(calls, 3);
  assert.ok(await hasDelivered("hsr", "QJH82KMC", queueHook.id, "new_code"));
  assert.equal((await db.execute("SELECT * FROM delivery_queue")).rows.length, 0);
});

test("Queue poll enqueues on discovery and retries without new candidates", async t => {
  const { getDbClient, hasDelivered } = await import("./src/db.js");
  await initDb();
  const config = loadConfig();
  const original = { webhooks: config.webhooks, games: config.games };
  const sources = SOURCES.splice(0, SOURCES.length, { id: "queue-source", game: "hsr", enabled: true,
    type: "hoyo-codes-json", name: "fixture", url: "https://source.invalid/" });
  t.after(() => { SOURCES.splice(0, SOURCES.length, ...sources); Object.assign(config, original); });
  config.webhooks = [queueHook];
  config.games = { hsr: { enabled: true } };
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => opts.method === "POST"
    ? (++posts === 1 ? new Response(null, { status: 503 }) : Response.json({ id: "ok" }))
    : Response.json({ codes: [{ code: "QJH82KME", status: "OK" }] }));
  await runPoll();
  const db = getDbClient();
  const job = (await db.execute("SELECT * FROM delivery_queue WHERE code='QJH82KME'")).rows[0];
  assert.equal(job?.state, "retry");
  await db.execute("UPDATE delivery_queue SET due=0 WHERE code='QJH82KME'");
  await runPoll();
  assert.equal(posts, 2);
  assert.ok(await hasDelivered("hsr", "QJH82KME", queueHook.id, "new_code"));
});

test("Queue dashboard lists exhausted retries without secrets", async t => {
  const { getDbClient } = await import("./src/db.js");
  const { drainQueue } = await import("./src/delivery.js");
  const { server } = await import("./server.js");
  await initDb();
  const db = getDbClient();
  const config = { webhooks: [queueHook] };
  await saveCodeCandidate(queueCode("QJH82KMF"), config.webhooks);
  const mock = t.mock.method(globalThis, "fetch", async () => new Response("secret-body", { status: 503 }));
  for (let i = 0; i < 6; i++) {
    const start = Date.now();
    await db.execute("UPDATE delivery_queue SET due=0 WHERE code='QJH82KMF'");
    await drainQueue(config);
    if (i < 4) assert.ok((await db.execute("SELECT due FROM delivery_queue WHERE code='QJH82KMF'")).rows[0].due >= start + 5000 * 2 ** i);
  }
  assert.equal(mock.mock.callCount(), 5);
  mock.mock.restore();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/public/deliveries`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.counts.failed, 1);
    assert.equal(body.items[0].code, "QJH82KMF");
    assert.doesNotMatch(JSON.stringify(body), /secret-body|discord.invalid|fixture-hook/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.execute("DELETE FROM delivery_queue WHERE code='QJH82KMF'");
  }
});

test("Copy tables respect expired headings despite generic introductions", () => {
  const html = `<h2>Expired codes</h2><p>Here are all the HSR codes:</p><div class="table-wrapper"><table>
    <tr><td><button data-copy-code="PAST1234">Copy code</button></td><td>50 Jade</td></tr></table></div>`;
  assert.deepEqual(parseHtmlCheerio("hsr", html, "https://www.pcgamesn.com/hsr").map(i => [i.code, i.status]),
    [["PAST1234", "expired"]]);
});

test("Copy tables keep plain rows and ignore headers and copy labels in other columns", () => {
  const html = `<table><tr><td><strong>Codes</strong></td><td>Rewards</td></tr>
    <tr><td>PLAIN123</td><td>50 Jade</td></tr>
    <tr><td>Bonus</td><td>100 Jade <button data-copy-code="BONUS456">Copy code</button></td></tr></table>`;
  assert.deepEqual(parseHtmlCheerio("hsr", html, "https://www.pcgamesn.com/hsr").map(i => [i.code, i.rewards]),
    [["PLAIN123", "50 Jade"], ["BONUS456", "100 Jade"]]);
});

test("PCGamesN copy tables and PC Gamer active list exclude inactive codes", () => {
  assert.equal(isValidCode("COMEBACK"), true);
  const table = `<p>Here are all the new HSR codes:</p><div class="table-wrapper"><div class="table-rail"><table>
    <tr><td><strong>Codes</strong></td><td>Rewards</td></tr>
    <tr><td><strong>7B4VU9SSYEVT</strong><span data-copy-code="7B4VU9SSYEVT">Copy code</span></td><td>50 stellar jade</td></tr></table></div></div>`;
  const list = `<div class="widget widget-contentparsed"><h2>Wuthering Waves codes</h2><ul><li><strong>WUTHERINGGIFT </strong>- 50 Astrite</li></ul>
    <p><strong>Inactive codes</strong></p><ul><li><strong>DCARD3VN7M</strong></li></ul>`;
  const codes = items => items.map(x => [x.code, x.status]);
  assert.deepEqual(codes(parseHtmlCheerio("hsr", table, "https://www.pcgamesn.com/hsr")), [["7B4VU9SSYEVT", "active"]]);
  assert.deepEqual(codes(parseHtmlCheerio("wuwa", list, "https://www.pcgamer.com/ww")), [["WUTHERINGGIFT", "active"]]);
});

test("GamesRadar distinguishes illustrated active list from expired codes", () => {
  const html = `<h2>Arknights: Endfield codes</h2><figure></figure><ul><li><strong>ENDFIELDGIFT –</strong> 150 Oroberyl</li></ul>
    <h2>Expired Arknight: Endfield codes</h2><ul><li><del>ENDFIELDSTEAM</del> – 8000 T-Creds</li></ul>`;
  assert.deepEqual(parseHtmlCheerio("endfield", html, "https://www.gamesradar.com/").map(i => [i.code, i.status]),
    [["ENDFIELDGIFT", "active"], ["ENDFIELDSTEAM", "expired"]]);
});

test("Crosspost burst waits per channel and survives repeated 429 without resending", async t => {
  const { getDbClient } = await import("./src/db.js");
  const { drainQueue } = await import("./src/delivery.js");
  await initDb();
  const db = getDbClient();
  const webhooks = ["burst-a", "burst-b"].map(id => ({ ...queueHook, id, autoPublish: true, channelId: "123456789012345679" }));
  const config = { webhooks, discordBotToken: "fixture" };
  let now = Date.now(), sends = 0, limits = 5;
  t.mock.method(Date, "now", () => now);
  const published = [];
  t.mock.method(globalThis, "fetch", async url => {
    if (!url.endsWith("/crosspost")) return Response.json({ id: String(++sends) });
    if (published.length === 3 && limits-- > 0) return Response.json({ retry_after: 60 }, { status: 429 });
    published.push(url.split("/").at(-2));
    return new Response(null, { status: 204 });
  });
  for (const code of ["QJH82KNP", "QJH82KNQ", "QJH82KNR"]) await saveCodeCandidate(queueCode(code), webhooks);
  await drainQueue(config);
  await drainQueue(config);
  now += 9999;
  await drainQueue(config);
  assert.deepEqual(published, ["1"]);
  for (let i = 0; i < 3; i++) { now += 10000; await drainQueue(config); }
  assert.equal(limits, 4);
  now += 59999;
  await drainQueue(config);
  assert.equal(limits, 4);
  for (let i = 0; i < 7; i++) { now += 60000; await drainQueue(config); }
  assert.equal(sends, 6);
  assert.deepEqual(published, ["1", "2", "3", "4", "5", "6"]);
});

test("Queue recovers a stale lease and retries crosspost without another webhook", async t => {
  const { getDbClient } = await import("./src/db.js");
  const { drainQueue } = await import("./src/delivery.js");
  await initDb();
  const db = getDbClient();
  const config = { webhooks: [{ ...queueHook, autoPublish: true, channelId: "123456789012345678" }], discordBotToken: "fixture" };
  await saveCodeCandidate(queueCode("QJH82KMG"), config.webhooks);
  await db.execute("UPDATE delivery_queue SET state='sending', due=1 WHERE code='QJH82KMG'");
  let sends = 0, publishes = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/crosspost")) return new Response(null, { status: ++publishes === 1 ? 503 : 204 });
    sends++;
    return Response.json({ id: "987654321" });
  });
  await drainQueue(config);
  await drainQueue(config);
  await db.execute("UPDATE delivery_queue SET due=0 WHERE code='QJH82KMG'");
  await drainQueue(config);
  assert.deepEqual([sends, publishes], [1, 2]);
  assert.equal((await db.execute("SELECT * FROM delivery_queue WHERE code='QJH82KMG'")).rows.length, 0);
});

test("Queue stores receipt and crosspost handoff atomically", async t => {
  const { getDbClient, hasDelivered } = await import("./src/db.js");
  const { drainQueue } = await import("./src/delivery.js");
  await initDb();
  const db = getDbClient();
  const config = { webhooks: [{ ...queueHook, autoPublish: true, channelId: "123456789012345678" }], discordBotToken: "fixture" };
  await saveCodeCandidate(queueCode("QJH82KMH"), config.webhooks);
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: "123" }));
  await db.execute("CREATE TEMP TRIGGER fail_handoff BEFORE UPDATE OF message_id ON delivery_queue BEGIN SELECT RAISE(ABORT, 'handoff failed'); END");
  try {
    await assert.rejects(drainQueue(config), /handoff failed/);
    assert.equal(await hasDelivered("hsr", "QJH82KMH", queueHook.id, "new_code"), false);
  } finally {
    await db.execute("DROP TRIGGER fail_handoff");
    await db.execute("DELETE FROM delivery_queue WHERE code='QJH82KMH'");
  }
});

test("Queue global cooldown applies to other hooks and later jobs", async t => {
  const { getDbClient } = await import("./src/db.js");
  const { drainQueue } = await import("./src/delivery.js");
  await initDb();
  const db = getDbClient();
  const config = { webhooks: [queueHook, { ...queueHook, id: "other" }] };
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ global: true, retry_after: 30 }, { status: 429 }));
  try {
    await saveCodeCandidate(queueCode("QJH82KML"), config.webhooks);
    await drainQueue(config);
    await saveCodeCandidate(queueCode("QJH82KMM"), config.webhooks);
    await drainQueue(config);
    assert.equal(mock.mock.callCount(), 1);
  } finally {
    await db.execute("DELETE FROM discord_cooldowns WHERE scope='*'");
    await db.execute("DELETE FROM delivery_queue WHERE code IN ('QJH82KML','QJH82KMM')");
  }
});

test("Performance: static responses honor compression preferences and validators", async () => {
  const { server } = await import("./server.js");
  const { get } = await import("node:http");
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const request = headers => new Promise((resolve, reject) => {
    get(`http://127.0.0.1:${server.address().port}/app.js`, { headers }, res => {
      res.resume();
      res.on("end", () => resolve(res));
    }).on("error", reject);
  });
  try {
    const gzip = await request({ "Accept-Encoding": "br;q=0, gzip" });
    assert.equal(gzip.headers["content-encoding"], "gzip");
    assert.ok(gzip.headers.etag);
    const cached = await request({ "Accept-Encoding": "gzip", "If-None-Match": gzip.headers.etag });
    assert.equal(cached.statusCode, 304);
    const plain = await request({ "Accept-Encoding": "identity" });
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.equal(plain.headers.vary, "Accept-Encoding");
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("Performance: SQLite orders the feed without temporary sorting", async () => {
  await initDb();
  const { getDbClient } = await import("./src/db.js");
  for (const filter of ["", "WHERE game='hsr'"]) {
    const { rows } = await getDbClient().execute(`EXPLAIN QUERY PLAN SELECT * FROM codes ${filter}
      ORDER BY CASE WHEN status='active' THEN 1 WHEN status='unconfirmed' THEN 2 ELSE 3 END, last_seen_at DESC LIMIT 200`);
    assert.doesNotMatch(rows.map(r => r.detail).join(" "), /TEMP B-TREE/);
  }
});

test("Performance: batch rolls back all candidates and jobs on write failure", async () => {
  await initDb();
  const { getDbClient, saveCodeBatch } = await import("./src/db.js");
  const db = getDbClient();
  const candidates = ["BZK931XA", "BZK931XB"].map(queueCode);
  await db.execute(`CREATE TEMP TRIGGER fail_batch BEFORE INSERT ON codes WHEN NEW.code='BZK931XB'
    BEGIN SELECT RAISE(ABORT, 'batch error'); END`);
  try {
    await assert.rejects(saveCodeBatch(candidates, [queueHook]), /batch error/);
    assert.equal((await getCodeRecords({ search: "BZK931" })).total, 0);
    assert.equal((await db.execute("SELECT * FROM delivery_queue WHERE code='BZK931XA'")).rows.length, 0);
  } finally { await db.execute("DROP TRIGGER fail_batch"); }
  const [saved] = await saveCodeBatch([
    { ...candidates[0], sources: ["first"], rewards: "100 Jade", expires: "Permanent" },
    { ...candidates[0], sources: ["second"], rewards: "" }
  ]);
  assert.equal(saved.eventType, "new_code");
  assert.equal(saved.record.verified_count, 2);
  assert.equal(saved.record.expires_at, "Permanent");
  assert.equal(saved.record.rewards, "100 Jade");
});

test("Performance: cache evicts old keys and expires idle entries", async t => {
  const { apiCache, getCachedApi, setCachedApi } = await import("./server.js");
  t.mock.timers.enable({ apis: ["Date"], now: 100000 });
  apiCache.clear();
  try {
    for (let i = 0; i < 200; i++) setCachedApi(String(i), { i });
    assert.ok(apiCache.size <= 64);
    assert.equal(getCachedApi("0"), null);
    assert.equal(getCachedApi("199").i, 199);
    t.mock.timers.tick(10001);
    setCachedApi("new", { i: 200 });
    assert.equal(apiCache.size, 1);
  } finally { apiCache.clear(); }
});

test("Performance: retention keeps recent errors, open runs and delivery receipts", async () => {
  const { pruneHistory, getDbClient, recordDelivery, hasDelivered } = await import("./src/db.js");
  await initDb();
  const db = getDbClient();
  const at = days => new Date(Date.now() - days * 86400000).toISOString();
  for (const [level, age] of [["INFO", 15], ["INFO", 1], ["ERROR", 20], ["WARN", 31]]) {
    await db.execute({ sql: "INSERT INTO system_logs(timestamp, level, category, message) VALUES (?,?,'retention-test','fixture')", args: [at(age), level] });
  }
  for (const status of ["success", "running"]) {
    await db.execute({ sql: "INSERT INTO runs(job_name,started_at,finished_at,status) VALUES ('retention-test',?,?,?)", args: [at(32), status === "running" ? "" : at(31), status] });
  }
  await recordDelivery("hsr", "QA7J8RK9", "local", "new_code", "ok");
  await pruneHistory();
  const logs = await db.execute("SELECT level FROM system_logs WHERE category='retention-test' ORDER BY id");
  assert.deepEqual(logs.rows.map(r => r.level), ["INFO", "ERROR"]);
  const runs = await db.execute("SELECT status FROM runs WHERE job_name='retention-test'");
  assert.deepEqual(runs.rows.map(r => r.status), ["running"]);
  assert.ok(await hasDelivered("hsr", "QA7J8RK9", "local", "new_code"));
});

test("Performance: poll overlaps games but limits parallelism and serializes each host", async t => {
  await initDb();
  const config = loadConfig();
  const games = config.games;
  config.games = { zzz: { enabled: false } };
  const fixtures = ["hsr", "genshin", "wuwa", "hsr", "nte", "endfield", "zzz"].map((game, i) => ({
    id: `perf-${i}`, type: "hoyo-codes-json", game, enabled: true, url: `https://fixture${i % 5}.invalid/${game}`
  }));
  const old = SOURCES.splice(0, SOURCES.length, ...fixtures);
  t.after(() => { SOURCES.splice(0, SOURCES.length, ...old); config.games = games; });
  const active = new Map();
  let calls = 0, peak = 0, overlap = false, collision = false;
  t.mock.method(globalThis, "fetch", async url => {
    const { host, pathname } = new URL(url);
    calls++;
    if (active.has(host)) collision = true;
    active.set(host, pathname);
    peak = Math.max(peak, active.size);
    if (new Set(active.values()).size > 1) overlap = true;
    await new Promise(resolve => setTimeout(resolve, 160));
    active.delete(host);
    return Response.json({ codes: [] });
  });
  await runPoll();
  assert.equal(calls, 6);
  assert.ok(overlap);
  assert.ok(peak <= 4);
  assert.equal(collision, false);
});

test("Performance: cancelled polling stops queued sources without starting network requests", async t => {
  await initDb();
  const old = SOURCES.splice(0, SOURCES.length, { id: "deadline", enabled: true, game: "hsr", url: "https://deadline.invalid/", type: "hoyo-codes-json" });
  t.after(() => SOURCES.splice(0, SOURCES.length, ...old));
  const network = t.mock.method(globalThis, "fetch", async () => Response.json({ codes: [] }));
  await runPoll(AbortSignal.abort());
  assert.equal(network.mock.callCount(), 0);
  const { getDbClient } = await import("./src/db.js");
  const last = await getDbClient().execute("SELECT status FROM runs ORDER BY id DESC LIMIT 1");
  assert.equal(last.rows[0].status, "error");
});

test("Performance: a later source cannot revive an already expired candidate", async () => {
  const { saveCodeBatch } = await import("./src/db.js");
  await initDb();
  const candidate = queueCode("BZK931XC");
  const [saved] = await saveCodeBatch([
    { ...candidate, sources: ["one"], expires: "2020-01-01" },
    { ...candidate, sources: ["two"], expires: "2099-01-01" }
  ]);
  assert.equal(saved.record.status, "expired");
  assert.equal(saved.eventType, null);
});

test("Integration: poll through HTTP reaches SQLite, dashboard and Discord transport", async t => {
  const api = await localApi(t);
  const localFetch = globalThis.fetch;
  const config = loadConfig();
  const original = { games: config.games, webhooks: config.webhooks };
  const old = SOURCES.splice(0, SOURCES.length, { id: "integration", enabled: true, game: "hsr",
    type: "hoyo-codes-json", url: "https://fixture.invalid/hsr" });
  t.after(() => { SOURCES.splice(0, SOURCES.length, ...old); Object.assign(config, original); });
  config.games = { hsr: { enabled: true } };
  config.webhooks = [queueHook];
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const host = new URL(url).hostname;
    if (host === "127.0.0.1") return localFetch(url, opts);
    if (host === "fixture.invalid") return Response.json({ codes: [{ code: "RT7KQ412Z", status: "OK" }] });
    assert.equal(host, "discord.invalid");
    posts.push(JSON.parse(opts.body));
    return Response.json({ id: "fixture-receipt" });
  });
  const feed = () => api("/api/public/codes?search=RT7KQ412Z").then(r => r.json());
  assert.equal((await feed()).pagination.total, 0);
  for (let cycle = 0; cycle < 2; cycle++) {
    assert.equal((await api("/api/run-now", { method: "POST" })).status, 200);
    const deadline = Date.now() + 5000;
    let state;
    do {
      await new Promise(resolve => setTimeout(resolve, 30));
      state = await (await api("/api/run-status")).json();
    } while (state.isPolling && Date.now() < deadline);
    assert.equal(state.progress.phase, "done");
  }
  assert.equal((await feed()).data[0].code, "RT7KQ412Z");
  assert.equal(posts.length, 1);
  assert.match(JSON.stringify(posts[0]), /RT7KQ412Z/);
});

async function localApi(t) {
  const { server } = await import("./server.js");
  await initDb();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (path, options) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
}

test("Integration: routes preserve manual code, feed, status and export contracts", async t => {
  const api = await localApi(t);
  const code = "RX83WQ94AP";
  const feed = () => api(`/api/public/codes?search=${code}`).then(r => r.json());
  const post = (path, status) => api(path, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ game: "hsr", code, status }) });
  assert.equal((await feed()).pagination.total, 0);
  assert.equal((await post("/api/manual-code", "active")).status, 200);
  assert.equal((await feed()).data[0].status, "active");
  const exported = await api("/api/public/codes/export?game=hsr&status=active");
  assert.ok((await exported.text()).split("\n").includes(code));
  assert.equal((await post("/api/code-status", "expired")).status, 200);
  assert.equal((await feed()).data[0].status, "expired");
  assert.equal((await api("/api/nonexistent")).status, 404);
});

test("Integration: performance snapshot tracks real requests and poll duration", async t => {
  const api = await localApi(t);
  const old = SOURCES.splice(0);
  t.after(() => SOURCES.push(...old));
  await runPoll();
  await api("/api/version");
  const response = await api("/api/public/metrics");
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.requests > 0 && data.rssBytes > 0 && data.averageMs >= 0);
  assert.ok(data.lastPollMs > 0);
  assert.equal(data.polling, false);
  assert.equal(data.lastPollPhase, "done");
  assert.doesNotMatch(JSON.stringify(data), /token|webhook|https?:/i);
});

test("Integration: dashboard serves its ES modules and monitoring panel", async t => {
  const api = await localApi(t);
  const html = await (await api("/")).text();
  assert.match(html, /type="module" src="app\.js/);
  assert.match(html, /id="runtimeMetrics"/);
  const entry = await (await api("/app.js")).text();
  const modules = [...entry.matchAll(/from "\.\/(\w+\.js)"/g)].map(m => m[1]);
  assert.ok(modules.length >= 4);
  for (const file of modules) {
    const response = await api(`/${file}`);
    assert.match(response.headers.get("content-type"), /javascript/);
    assert.match(await response.text(), /export /);
  }
});

test("Integration: test-mode configuration never writes the live config file", async () => {
  const { execFileSync } = await import("node:child_process");
  const cwd = fs.mkdtempSync(join(tmpdir(), "relay-config-"));
  try {
    const state = new URL("./src/state.js", import.meta.url).href;
    execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { loadConfig, saveConfig } from ${JSON.stringify(state)};
      saveConfig({ ...loadConfig(), pollSeconds: 123 });
      if (loadConfig().pollSeconds !== 123) throw Error("Missing test configuration");
    `], { cwd, env: { ...process.env, TEST_DB_PATH: "data/test.sqlite", DISCORD_WEBHOOK_URL: "" } });
    assert.equal(fs.existsSync(join(cwd, "data/config.json")), false);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test("Silver Palace: registry, default config, sources and Discord routing", async t => {
  const api = await localApi(t);
  const { data } = await (await api("/api/public/games")).json();
  assert.equal(data.silverpalace?.name, "Silver Palace");
  assert.equal(loadConfig().games.silverpalace.enabled, true);
  const sources = SOURCES.filter(s => s.game === "silverpalace" && s.enabled);
  assert.deepEqual(sources.map(s => new URL(s.url).hostname).sort(), ["beebom.com", "www.eurogamer.net", "www.pocketgamer.com"]);
  const record = { game: "silverpalace", code: "SP777", status: "active" };
  assert.equal((await api("/api/manual-code", { method: "POST", body: JSON.stringify(record) })).status, 200);
  const feed = await (await api("/api/public/codes?game=silverpalace")).json();
  assert.ok(feed.data.some(c => c.code === record.code));
  const embed = renderDiscordEmbed(record).embeds[0];
  assert.match(embed.title, /Silver Palace/);
  assert.ok(embed.fields.some(f => f.value.includes("Redemption Code")));
  assert.equal(allowsGame({ allGames: false, games: ["silverpalace"] }, record.game), true);
  assert.equal(allowsGame({ allGames: false, games: ["zzz"] }, record.game), false);
});

test("Silver Palace: merge verified lists without copy buttons or guide text", async () => {
  const { saveCodeBatch } = await import("./src/db.js");
  await initDb();
  const pages = [
    `<h2>All New Silver Palace Codes</h2><ul><li><strong>SP888</strong>: 20k Ounces <button data-copy-text="SP888">Copy</button></li></ul>
     <h2>How to redeem Silver Palace codes</h2><ol><li><b>Settings</b> - Account</li></ol>`,
    `<h2>Valid Codes &amp; Rewards</h2><ul><li><strong>SP888</strong> - 20k Ounces</li></ul>`,
    `<h2>Active Silver Palace codes</h2><ul><li><strong>SP888</strong> - 20k Ounces</li></ul>`
  ];
  const candidates = SOURCES.filter(s => s.game === "silverpalace").flatMap((source, i) =>
    parseHtmlCheerio(source.game, pages[i], source.url));
  assert.equal(candidates.length, 3);
  assert.ok(candidates.every(c => c.code === "SP888" && c.rewards === "20k Ounces"));
  const saved = await saveCodeBatch(candidates);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].record.verified_count, 3);
  assert.equal(saved[0].record.status, "active");
});

test("Mixed queue tags only the last webhook before a Force Send crosspost", async t => {
  const { getDbClient } = await import("./src/db.js");
  const { drainQueue } = await import("./src/delivery.js");
  await initDb();
  const hook = { ...queueHook, id: "mixed", rolesToTag: ["123"], usersToTag: ["456"],
    autoPublish: true, channelId: "123456789012345670" };
  const config = { webhooks: [hook], discordBotToken: "fixture" };
  const db = getDbClient();
  t.after(async () => { await db.execute("DELETE FROM delivery_queue WHERE webhook_id='mixed'"); });
  for (const code of ["MXTK908A", "MXTK908B"]) await saveCodeCandidate(queueCode(code), [hook]);
  await db.execute(`INSERT INTO delivery_queue (game,code,webhook_id,event_type,message_id)
    VALUES ('hsr','MXTK908A','mixed','force_send:789','789')`);
  const contents = [];
  let published = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.endsWith("/crosspost")) { published++; return Response.json({}); }
    contents.push(JSON.parse(opts.body).content || "");
    return Response.json({ id: String(contents.length) });
  });
  await drainQueue(config);
  assert.equal(published, 1);
  assert.deepEqual(contents, ["", "<@&123> <@456>"]);
});

test("Force send queues each crosspost even for repeated broadcasts", async t => {
  const api = await localApi(t);
  const { getDbClient } = await import("./src/db.js");
  const config = loadConfig();
  const original = { games: config.games, webhooks: config.webhooks, discordBotToken: config.discordBotToken };
  t.after(() => Object.assign(config, original));
  config.games = { ...config.games, silverpalace: { enabled: false } };
  config.webhooks = [{ ...queueHook, id: "force-test", autoPublish: true, channelId: "123456789012345677" }];
  config.discordBotToken = "fixture";
  await saveCodeCandidate({ ...queueCode("XQJH82KNY"), game: "silverpalace" }, []);
  const local = globalThis.fetch;
  let sends = 0, publishes = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (new URL(url).hostname === "127.0.0.1") return local(url, opts);
    if (url.endsWith("/crosspost")) {
      publishes++;
      return Response.json({});
    }
    return Response.json({ id: String(++sends) });
  });
  for (let i = 0; i < 2; i++) {
    const res = await api("/api/force-send", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: "silverpalace" }) });
    assert.ok((await res.json()).sentCount > 0);
  }
  assert.equal(publishes, 0);
  const jobs = await getDbClient().execute("SELECT message_id FROM delivery_queue WHERE webhook_id='force-test'");
  assert.equal(new Set(jobs.rows.map(j => j.message_id)).size, sends);
  const { drainQueue } = await import("./src/delivery.js");
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const job of jobs.rows) {
    await drainQueue(config);
    now += 10000;
  }
  assert.equal(publishes, sends);
});

test("Silver Palace: dashboard offers game filters, manual entry, broadcast and webhook choice", async t => {
  const api = await localApi(t);
  const page = await (await api("/")).text();
  assert.equal((page.match(/option value="silverpalace"/g) || []).length, 2);
  assert.match(page, /data-game="silverpalace"/);
  assert.match(await (await api("/webhooks.js")).text(), /hook-game-silverpalace/);
  assert.match(await (await api("/codes.js")).text(), /card-silverpalace/);
  const icon = await api("/assets/icons/silverpalace.svg");
  assert.equal(icon.headers.get("content-type"), "image/svg+xml");
});

// Only remove the database created by this test process. Let node:test set the exit code.
test.after(async () => {
  const { getDbClient } = await import("./src/db.js");
  getDbClient().close();
  try {
    fs.rmSync(testDir, { recursive: true, force: true });
  } catch (err) {
    // Windows libSQL can hold files until process exit. Leave only the private temp directory.
    if (process.platform !== "win32" || !["EBUSY", "EPERM"].includes(err.code)) throw err;
  }
});