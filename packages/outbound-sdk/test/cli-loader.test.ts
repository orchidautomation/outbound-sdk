// OUT-161: the CLI as a loader. `--jsonl` writes a record per line as pages
// arrive, stdout holds only records and the last stderr line is the
// `{ meta, ok }` summary; `--cursor` resumes where
// `meta.cursor` says; `leads --since` filters by creation time; a list
// `--limit` cut off exits 3, so a script cannot take it for a whole load.
// OUT-163: `stats --scope sender` reads every sender in batches.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";
import type { CliIo } from "../src/cli/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { demoData, memory } from "../src/memory/index.ts";
import type { MemoryData } from "../src/memory/index.ts";
import { createClock } from "./helpers/clock.ts";
import { createFetch, json } from "./helpers/http.ts";
import type { RecordedRequest } from "./helpers/http.ts";

const DAY = 86_400_000;
const START = Date.parse("2026-11-01T00:00:00.000Z");

const leads = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    campaignId: "c1",
    createdAt: new Date(START + index * DAY).toISOString(),
    email: `person${index + 1}@example.com`,
    id: `l${index + 1}`,
  }));

const address = (index: number) => `person${index + 1}@d${index}.example.com`;

const DATA: MemoryData = { campaigns: [{ id: "c1" }], leads: leads(12) };

const cli = async (argv: string[], io: Partial<CliIo> = {}) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    adapter: memory({ data: DATA, workspaceId: "acme" }),
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
    ...io,
  });

  return { code, err, out };
};

interface Line {
  readonly ref?: string;
  readonly sent?: number | null;
  readonly scopeRef?: string;
  readonly ok?: boolean;
  readonly error?: { readonly code: string };
  readonly meta?: {
    readonly complete: boolean;
    readonly cursor?: string | null;
    readonly records: number;
    readonly repeats?: number;
    readonly notes: string[];
  };
}

const lines = (out: readonly string[]): Line[] =>
  out.map((line) => {
    assert.doesNotMatch(line, /\n/u, "one JSON value per line");

    return JSON.parse(line) as Line;
  });

test("--jsonl writes a record per line on stdout, and the summary that counts them last on stderr", async () => {
  const { code, err, out } = await cli(["leads", "--jsonl", "--limit", "100"]);
  const parsed = lines(out);
  const last = lines(err.slice(-1)).at(-1);

  assert.equal(code, 0);
  assert.equal(parsed.length, 12);
  assert.deepEqual(
    parsed.map((line) => line.ref),
    leads(12).map((lead) => `memory:acme:${lead.id}`)
  );
  assert.equal(last?.ok, true);
  assert.equal(last?.meta?.complete, true);
  assert.equal(last?.meta?.records, 12);
  assert.equal(last?.meta?.cursor, undefined, "nothing left to resume");
});

test("--limit cut off exits 3 with a cursor, and --cursor reads the rest with no repeat", async () => {
  const first = await cli(["leads", "--jsonl", "--limit", "5"]);
  const head = lines(first.out);
  const meta = lines(first.err.slice(-1)).at(-1)?.meta;

  assert.equal(first.code, 3, "a cut-off load is not a whole one");
  assert.equal(meta?.complete, false);
  assert.equal(meta?.records, 5);
  assert.equal(meta?.repeats, 0);
  assert.equal(typeof meta?.cursor, "string");
  assert.match(first.err.join("\n"), /To resume, pass --cursor \S+\./u);

  const rest = await cli([
    "leads",
    "--jsonl",
    "--limit",
    "100",
    "--cursor",
    String(meta?.cursor),
  ]);

  const tail = lines(rest.out);

  assert.equal(rest.code, 0);
  assert.equal(head.length, 5);
  assert.equal(tail.length, 7);
  assert.deepEqual(
    [...head, ...tail].map((line) => line.ref),
    leads(12).map((lead) => `memory:acme:${lead.id}`),
    "every lead once, in order"
  );

  // The envelope says the same.
  const envelope = await cli(["leads", "--limit", "5"]);

  const parsed = JSON.parse(envelope.out.join("\n")) as Line & {
    data: { items: unknown[] };
  };

  assert.equal(envelope.code, 3);
  assert.equal(parsed.meta?.cursor, meta?.cursor);
});

test("a cut inside a page says how many records the cursor reads again", async () => {
  // --since keeps the vendor's page size where the SDK filters by date.
  const { code, err } = await cli(
    ["leads", "--jsonl", "--since", "2026-11-01", "--limit", "3"],
    {
      adapter: memory({
        capabilities: { "leads.since": "client" },
        data: DATA,
        workspaceId: "acme",
      }),
    }
  );

  const meta = lines(err.slice(-1)).at(-1)?.meta;

  assert.equal(code, 3);
  assert.equal(meta?.repeats, 3);
  assert.equal(meta?.cursor, null, "the first page: resume from the start");
  assert.match(
    err.join("\n"),
    /run it again without --cursor; the first 3 records it reads were printed already, so dedupe on ref/u
  );
});

test("leads --since keeps the leads created since then, and says when the SDK filtered", async () => {
  const server = await cli(["leads", "--since", "2026-11-10"]);

  const answer = JSON.parse(server.out.join("\n")) as {
    data: { items: { ref: string }[] };
    meta: { complete: boolean; notes: string[] };
  };

  assert.equal(server.code, 0);
  assert.deepEqual(
    answer.data.items.map((lead) => lead.ref),
    ["memory:acme:l10", "memory:acme:l11", "memory:acme:l12"]
  );
  assert.deepEqual(answer.meta.notes, []);

  const client = await cli(["leads", "--since", "2026-11-10", "--compact"], {
    adapter: memory({
      capabilities: { "leads.since": "client" },
      data: DATA,
      workspaceId: "acme",
    }),
  });

  const note =
    "memory cannot filter leads by date, so --since reads every one and keeps those since 2026-11-10: it costs as many requests as reading them all.";

  assert.equal(client.code, 0);
  assert.ok(client.err.includes(note));
  assert.ok(
    (JSON.parse(client.out.join("\n")) as typeof answer).meta.notes.includes(
      note
    )
  );
  assert.equal(
    (JSON.parse(client.out.join("\n")) as typeof answer).data.items.length,
    3
  );
});

test("a failure part way gives the cursor to resume from, on one line under --jsonl", async () => {
  const [account] = (
    JSON.parse(
      readFileSync(
        new URL(
          "../../../fixtures/instantly/listAccounts.json",
          import.meta.url
        ),
        "utf-8"
      )
    ) as { items: Record<string, unknown>[] }
  ).items;

  const http = createFetch((request: RecordedRequest) => {
    const url = new URL(request.url);

    return url.searchParams.has("starting_after")
      ? json({ message: "Unauthorized" }, 401)
      : json({
          items: [account, { ...account, email: "person2@example.com" }],
          next_starting_after: "person2@example.com",
        });
  });

  const clock = createClock();

  const { code, err, out } = await clock.settle(
    cli(["senders", "--jsonl", "--limit", "10"], {
      adapter: instantly({ apiKey: "inst_key_for_client_a_0001" }),
      fetch: http.fetch,
      runtime: clock.runtime,
    })
  );

  const parsed = lines(out);
  const last = lines(err.slice(-1)).at(-1);

  assert.equal(code, 1);
  assert.equal(parsed.length, 2, "the two senders read, and nothing else");
  assert.ok(
    parsed.every((line) => line.ok === undefined && line.error === undefined)
  );
  assert.match(err.at(-2) ?? "", /^Unauthorized: /u);
  assert.equal(last?.ok, false);
  assert.equal(last?.error?.code, "Unauthorized");
  assert.equal(typeof last?.meta?.cursor, "string", "where page 2 starts");

  // Without --jsonl, page one was held back and never printed, so the
  // cursor starts over rather than skip it.
  const held = await clock.settle(
    cli(["senders", "--limit", "10", "--compact"], {
      adapter: instantly({ apiKey: "inst_key_for_client_a_0001" }),
      fetch: http.fetch,
      runtime: clock.runtime,
    })
  );

  const failed = JSON.parse(held.out.join("\n")) as Line & { data: unknown };

  assert.equal(held.code, 1);
  assert.equal(failed.data, null);
  assert.equal(
    failed.meta?.cursor,
    null,
    "from the start: nothing was printed"
  );
});

test("campaigns --search --jsonl prints the matches as lines", async () => {
  const { code, err, out } = await cli(
    ["campaigns", "--search", "c", "--jsonl"],
    {
      adapter: memory({
        data: {
          campaigns: [
            { id: "c1", name: "Alpha" },
            { id: "c2", name: "Charlie" },
          ],
        },
        workspaceId: "acme",
      }),
    }
  );

  const parsed = lines(out);

  assert.equal(code, 0);
  assert.deepEqual(
    parsed.map((line) => line.ref),
    ["memory:acme:c2"]
  );
  assert.equal(lines(err.slice(-1)).at(-1)?.meta?.records, 1);
});

test("stats --scope sender reads every sender in batches, a row per line with --jsonl", async () => {
  const [account] = (
    JSON.parse(
      readFileSync(
        new URL(
          "../../../fixtures/instantly/listAccounts.json",
          import.meta.url
        ),
        "utf-8"
      )
    ) as { items: Record<string, unknown>[] }
  ).items;

  const http = createFetch((request: RecordedRequest) => {
    const url = new URL(request.url);

    if (url.pathname === "/api/v2/accounts") {
      return json({
        items: Array.from({ length: 3 }, (_, index) => ({
          ...account,
          email: address(index),
        })),
      });
    }

    if (url.pathname === "/api/v2/accounts/analytics/daily") {
      return json(
        url.searchParams.getAll("emails").map((email) => ({
          date: "2026-11-02",
          email_account: email,
          sent: 4,
        }))
      );
    }

    return json(url.pathname === "/api/v2/campaigns" ? { items: [] } : []);
  });

  const clock = createClock();

  const { code, err, out } = await clock.settle(
    cli(
      [
        "stats",
        "--scope",
        "sender",
        "--by",
        "day",
        "--from",
        "2026-11-01",
        "--to",
        "2026-11-07",
        "--jsonl",
      ],
      {
        adapter: instantly({ apiKey: "inst_key_for_client_a_0001" }),
        fetch: http.fetch,
        runtime: clock.runtime,
      }
    )
  );

  const parsed = lines(out);

  assert.equal(code, 0);
  // Three senders, a row for each of the seven days: the reported day and six zeros.
  assert.equal(parsed.length, 21, "three senders, seven days each");
  assert.deepEqual(
    parsed.map((row) => row.sent),
    Array.from({ length: 3 }, () => [0, 4, 0, 0, 0, 0, 0]).flat()
  );
  assert.equal(
    http.requests.filter(
      (request) =>
        new URL(request.url).pathname === "/api/v2/accounts/analytics/daily"
    ).length,
    1,
    "the three senders in one daily read"
  );
  assert.equal(lines(err.slice(-1)).at(-1)?.meta?.records, 21);

  const refused = await cli(["stats", "--scope", "campaign", "--sender", "x"]);
  assert.equal(refused.code, 1);
});

test("--jsonl stdout holds only records; the summary is the last stderr line", async () => {
  const senders = Array.from({ length: 4 }, (_, index) => ({
    address: address(index),
    id: `s${index + 1}`,
  }));

  const { code, err, out } = await cli(
    ["senders", "--jsonl", "--limit", "1000"],
    {
      adapter: memory({ data: { senders }, workspaceId: "acme" }),
    }
  );

  const rows = out.map((line) => JSON.parse(line) as { address: string });

  assert.equal(code, 0);
  assert.deepEqual(
    rows.map((row) => row.address),
    senders.map((sender) => sender.address),
    "every stdout line is a sender, read as row.address"
  );

  const summary = JSON.parse(err.at(-1) ?? "") as Line;

  assert.equal(summary.ok, true);
  assert.equal(summary.meta?.complete, true);
  assert.equal(summary.meta?.records, senders.length);
});

// The commands that take --jsonl, with what each needs to answer on the demo data.
const demo = () =>
  memory({
    data: demoData({ now: "2026-10-08T12:00:00.000Z" }),
    workspaceId: "acme",
  });

const JSONL_COMMANDS: Readonly<Record<string, string[]>> = {
  blocklist: [],
  campaigns: [],
  leads: [],
  lists: [],
  replies: [],
  senders: [],
  stats: ["--scope", "campaign"],
  tags: [],
  thread: ["thr_1"],
  webhooks: [],
};

test("every command that takes --jsonl prints its records on stdout and its summary on stderr", async () => {
  // The usage text lists a command's options, so it says which take --jsonl.
  const usage = await cli(["help"]);

  const taking = usage.out
    .join("\n")
    .split("\n")
    .flatMap((line) => {
      const [name] = line.trim().split(" ");

      // `native` takes --jsonl only with --all, and the demo data has no
      // native reads: test/cli-native-all.test.ts covers it.
      return name !== undefined &&
        name !== "native" &&
        line.includes("[--jsonl]")
        ? [name]
        : [];
    })
    .toSorted();

  assert.deepEqual(
    taking,
    Object.keys(JSONL_COMMANDS).toSorted(),
    "a command that takes --jsonl is added here with its arguments"
  );

  for (const [name, args] of Object.entries(JSONL_COMMANDS)) {
    const plain = await cli([name, ...args, "--compact"], { adapter: demo() });
    const streamed = await cli([name, ...args, "--jsonl"], { adapter: demo() });

    const whole = JSON.parse(plain.out.join("\n")) as {
      data: { items?: unknown[]; rows?: unknown[] };
      meta: { records?: number };
      ok: boolean;
    };

    const items = whole.data.items ?? whole.data.rows;

    assert.ok(Array.isArray(items), `${name}: a list answer`);
    assert.equal(streamed.code, plain.code, `${name}: same exit code`);
    assert.deepEqual(
      streamed.out.map((line) => JSON.parse(line) as unknown),
      items,
      `${name}: stdout is the records, and only them`
    );

    const summary = JSON.parse(streamed.err.at(-1) ?? "") as {
      data?: unknown;
      meta: { records: number };
      ok: boolean;
    };

    assert.equal(summary.ok, true, `${name}: summary is the last stderr line`);
    assert.equal(summary.data, undefined, `${name}: summary carries no data`);
    assert.equal(summary.meta.records, items.length, `${name}: records`);
  }
});

test("a refused flag under --jsonl leaves stdout empty and the failure last on stderr", async () => {
  const { code, err, out } = await cli(["senders", "--jsonl", "--limit", "0"]);

  const failure = JSON.parse(err.at(-1) ?? "") as Line;

  assert.equal(code, 1);
  assert.deepEqual(out, []);
  assert.equal(failure.ok, false);
  assert.equal(failure.error?.code, "Invalid");
  assert.match(err.at(-2) ?? "", /^Invalid: /u);
});

test("stats --scope sender on the memory demo has a row for every sender `senders` lists (OUT-272)", async () => {
  const io = {
    adapter: memory({ data: demoData({ now: "2026-11-14T12:00:00Z" }) }),
  };

  const senders = await cli(["senders", "--jsonl"], io);
  const stats = await cli(["stats", "--scope", "sender", "--jsonl"], io);

  assert.equal(stats.code, 0, stats.err.join(""));

  const listed = lines(senders.out).map((row) => row.ref);
  const rows = lines(stats.out);

  assert.equal(listed.length, 2);
  assert.deepEqual(
    rows.map((row) => row.scopeRef).toSorted(),
    listed.toSorted()
  );
  assert.equal(lines(stats.err.slice(-1)).at(-1)?.meta?.complete, true);
});
