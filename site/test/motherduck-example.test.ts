import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { DuckDBInstance } from "@duckdb/node-api";

const ROOT = path.resolve(import.meta.dirname, "../..");

test("MotherDuck rates use common sent rows and keep email separate from LinkedIn", async () => {
  const db = await DuckDBInstance.create(":memory:");
  const connection = await db.connect();

  try {
    await connection.run(`
      CREATE TABLE campaigns (
        provider VARCHAR,
        workspace_id VARCHAR,
        ref VARCHAR,
        name VARCHAR,
        channel VARCHAR
      );
      INSERT INTO campaigns VALUES
        ('memory', 'acme', 'email-ref', 'email-camp', 'email'),
        ('memory', 'acme', 'linkedin-ref', 'linkedin-camp', 'linkedin');

      CREATE TABLE daily_metrics (
        provider VARCHAR,
        workspace_id VARCHAR,
        scope VARCHAR,
        scope_ref VARCHAR,
        date DATE,
        sent BIGINT,
        delivered BIGINT,
        opened BIGINT,
        replied BIGINT,
        positive BIGINT,
        bounced BIGINT,
        connections_sent BIGINT,
        connections_accepted BIGINT
      );
      INSERT INTO daily_metrics VALUES
        ('memory', 'acme', 'campaign', 'email-ref', '2026-11-02', 100, 100, 80, 5, 1, 2, NULL, NULL),
        ('memory', 'acme', 'campaign', 'email-ref', '2026-11-03', 100, NULL, 70, 5, 1, 2, NULL, NULL),
        ('memory', 'acme', 'campaign', 'email-ref', '2026-11-04', 100, NULL, NULL, NULL, NULL, 2, NULL, NULL),
        ('memory', 'acme', 'campaign', 'linkedin-ref', '2026-11-02', 50, NULL, NULL, 20, 3, NULL, 50, 15),
        ('memory', 'acme', 'sender', 'sender-ref', '2026-11-02', 100, 100, 80, 5, 1, 2, NULL, NULL),
        ('memory', 'acme', 'sender', 'sender-ref', '2026-11-03', 100, NULL, 70, 5, 1, 2, NULL, NULL),
        ('memory', 'acme', 'sender', 'sender-ref', '2026-11-04', 100, NULL, NULL, NULL, NULL, 2, NULL, NULL);

      CREATE TABLE replies (
        provider VARCHAR,
        workspace_id VARCHAR,
        category VARCHAR,
        unread BOOLEAN
      );
      CREATE TABLE senders (
        provider VARCHAR,
        workspace_id VARCHAR,
        ref VARCHAR,
        address VARCHAR,
        name VARCHAR,
        kind VARCHAR,
        status VARCHAR,
        warmup_score DOUBLE
      );
      INSERT INTO senders VALUES
        ('memory', 'acme', 'sender-ref', 'sender@example.test', 'Sender 1', 'email', 'active', 0.7);
    `);

    await connection.run(
      readFileSync(
        path.join(ROOT, "examples/motherduck-data-dive/sql/models.sql"),
        "utf-8"
      )
    );

    const summary = await connection.runAndReadAll(
      "SELECT campaign, reply_rate, open_rate FROM campaign_summary ORDER BY campaign"
    );

    const summaryRows = summary.getRowObjects();
    summary.closeSync();

    const email = summaryRows.find((row) => row.campaign === "email-camp");

    assert.equal(email?.reply_rate, 0.05);
    assert.equal(email?.open_rate, 0.75);

    const changes = await connection.runAndReadAll(
      "SELECT reply_rate_recent FROM campaign_change WHERE campaign = 'email-camp'"
    );

    const changeRows = changes.getRowObjects();
    changes.closeSync();
    assert.equal(changeRows[0]?.reply_rate_recent, 0.05);

    const weekly = await connection.runAndReadAll(
      "SELECT channel, reply_rate FROM workspace_weekly ORDER BY channel"
    );

    const weeklyRows = weekly.getRowObjects();
    weekly.closeSync();
    assert.deepEqual(
      weeklyRows.map((row) => [row.channel, row.reply_rate]),
      [
        ["email", 0.05],
        ["linkedin", 0.4],
      ]
    );

    const sender = await connection.runAndReadAll(
      "SELECT reply_rate FROM sender_health WHERE sender_ref = 'sender-ref'"
    );

    const senderRows = sender.getRowObjects();
    sender.closeSync();
    assert.equal(senderRows[0]?.reply_rate, 0.05);
  } finally {
    connection.closeSync();
    db.closeSync();
  }
});
