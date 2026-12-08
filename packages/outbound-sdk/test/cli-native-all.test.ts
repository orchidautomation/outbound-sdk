// `outbound native <name> --all`: a cursor-paged native read walked to its
// last page through the CLI's own run(), with fixture pages on an injected
// fetch. Expected values come from the fixture pages, not from the code.

import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { createFetch, json } from "./helpers/http.ts";
import type { RecordedRequest } from "./helpers/http.ts";
import { KEY } from "./instantly/suite.ts";

interface Page {
  readonly items: readonly { id: string }[];
  readonly next?: string;
}

const ids = (...names: string[]) => names.map((id) => ({ id }));

// Three pages of an invented audit log, served by starting_after.
const THREE: Readonly<Record<string, Page>> = {
  "": { items: ids("a1", "a2", "a3"), next: "p2" },
  p2: { items: ids("b1", "b2", "b3"), next: "p3" },
  p3: { items: ids("c1", "c2") },
};

const serve = (pages: Readonly<Record<string, Page>>) =>
  createFetch((request: RecordedRequest) => {
    const url = new URL(request.url);
    const page = pages[url.searchParams.get("starting_after") ?? ""];

    if (page === undefined) {
      return json({ message: "no such page" }, 404);
    }

    // An undefined next is left out of the JSON, like a last page.
    return json({ items: page.items, next_starting_after: page.next });
  });

interface Result {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly lines: string[];
  readonly requests: RecordedRequest[];
  readonly answer: {
    readonly ok: boolean;
    readonly data: { items?: { id: string }[] } & Record<string, unknown>;
    readonly error?: { code: string; message: string };
    readonly meta: {
      readonly complete: boolean;
      readonly cursor?: string | null;
      readonly notes: string[];
      readonly requests: number;
    };
  };
}

const cli = async (
  argv: string[],
  pages: Readonly<Record<string, Page>> = THREE
): Promise<Result> => {
  const http = serve(pages);
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    adapter: instantly({ apiKey: KEY, workspaceId: "client-a" }),
    fetch: http.fetch,
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
  });

  const joined = out.join("\n");

  return {
    // With --jsonl the answer's envelope is the last line on stderr.
    answer: parse(argv.includes("--jsonl") ? envelope(err) : joined),
    code,
    err: err.join("\n"),
    lines: out,
    out: joined,
    requests: http.requests,
  };
};

// The envelope is the stderr line that parses as one.
const envelope = (lines: readonly string[]): string =>
  lines.findLast((line) => line.startsWith('{"data"')) ?? "";

const parse = (text: string): Result["answer"] => {
  try {
    return JSON.parse(text) as Result["answer"];
  } catch {
    return {} as Result["answer"];
  }
};

const itemIds = (result: Result): string[] =>
  (result.answer.data.items ?? []).map((item) => item.id);

const starts = (result: Result): (string | null)[] =>
  result.requests.map((request) =>
    new URL(request.url).searchParams.get("starting_after")
  );

const NATIVE = ["native", "auditLogs", "--provider", "instantly"];

test("--all reads every page", async () => {
  const result = await cli([...NATIVE, "--all"]);

  assert.equal(result.code, 0);
  assert.deepEqual(itemIds(result), [
    "a1",
    "a2",
    "a3",
    "b1",
    "b2",
    "b3",
    "c1",
    "c2",
  ]);
  assert.equal(result.answer.meta.complete, true);
  assert.equal(result.requests.length, 3);
  assert.deepEqual(starts(result), [null, "p2", "p3"]);

  for (const request of result.requests) {
    assert.equal(new URL(request.url).searchParams.get("limit"), "100");
  }
});

test("a next marker on an empty last page ends the walk", async () => {
  const result = await cli([...NATIVE, "--all"], {
    ...THREE,
    p3: { items: ids("c1", "c2"), next: "p4" },
    p4: { items: [] },
  });

  assert.equal(result.code, 0);
  assert.equal(itemIds(result).length, 8);
  assert.equal(result.answer.meta.complete, true);
  assert.equal(result.requests.length, 4);
});

test("--max-pages 2 stops on a page and resumes with no duplicates", async () => {
  const first = await cli([...NATIVE, "--all", "--max-pages", "2"]);

  assert.equal(first.code, 3);
  assert.deepEqual(itemIds(first), ["a1", "a2", "a3", "b1", "b2", "b3"]);
  assert.equal(first.answer.meta.complete, false);
  assert.ok(
    first.answer.meta.notes.some((note) => note.includes("--max-pages 2"))
  );
  assert.equal(typeof first.answer.meta.cursor, "string");
  assert.equal(first.requests.length, 2);

  const rest = await cli([
    ...NATIVE,
    "--all",
    "--cursor",
    String(first.answer.meta.cursor),
  ]);

  assert.equal(rest.code, 0);
  assert.deepEqual(itemIds(rest), ["c1", "c2"]);
  assert.equal(rest.answer.meta.complete, true);
  assert.deepEqual(starts(rest), ["p3"]);
});

test("--max-records 4 returns at most 4", async () => {
  const result = await cli([...NATIVE, "--all", "--max-records", "4"]);

  assert.equal(result.code, 3);
  assert.deepEqual(itemIds(result), ["a1", "a2", "a3", "b1"]);
  assert.equal(result.answer.meta.complete, false);
  assert.ok(
    result.answer.meta.notes.some((note) => note.includes("--max-records 4"))
  );

  for (const request of result.requests) {
    assert.equal(new URL(request.url).searchParams.get("limit"), "4");
  }
});

test("--max-records inside a page says what repeats", async () => {
  const result = await cli([
    ...NATIVE,
    "--input",
    '{"limit":3}',
    "--all",
    "--max-records",
    "4",
  ]);

  assert.equal(result.code, 3);
  assert.equal(itemIds(result).length, 4);
  assert.ok(
    result.answer.meta.notes.some(
      (note) => note.includes("1 record") && note.includes("dedupe on id")
    ),
    result.answer.meta.notes.join("|")
  );
});

test("--all --jsonl writes one item per line", async () => {
  const result = await cli([...NATIVE, "--all", "--jsonl"]);

  assert.equal(result.code, 0);

  assert.deepEqual(
    result.lines.map((line) => (JSON.parse(line) as { id: string }).id),
    ["a1", "a2", "a3", "b1", "b2", "b3", "c1", "c2"]
  );
  assert.ok(result.err.includes('"complete"'), result.err);
});

test("--all on an unpaged read is refused before any request", async () => {
  const result = await cli([
    "native",
    "launchedCampaignCount",
    "--all",
    "--provider",
    "instantly",
  ]);

  assert.equal(result.code, 1);
  assert.equal(result.answer.error?.code, "Invalid");
  assert.match(result.answer.error?.message ?? "", /not paged by cursor/u);
  assert.equal(result.requests.length, 0);
});

for (const flag of [
  ["--max-pages", "2"],
  ["--max-records", "2"],
  ["--cursor", "abc"],
  ["--jsonl"],
]) {
  test(`${flag[0]} needs --all`, async () => {
    const result = await cli([...NATIVE, ...flag]);

    assert.equal(result.code, 1);
    assert.equal(result.answer.error?.code, "Invalid");
    assert.match(result.answer.error?.message ?? "", /needs --all/u);
    assert.equal(result.requests.length, 0);
  });
}

for (const flag of [
  ["--max-pages", "0"],
  ["--max-records", "x"],
]) {
  test(`${flag[0]} ${flag[1]} is refused`, async () => {
    const result = await cli([...NATIVE, "--all", ...flag]);

    assert.equal(result.code, 1);
    assert.equal(result.answer.error?.code, "Invalid");
    assert.equal(result.requests.length, 0);
  });
}

test("--cursor with starting_after is refused", async () => {
  const result = await cli([
    ...NATIVE,
    "--all",
    "--cursor",
    "abc",
    "--input",
    '{"starting_after":"p2"}',
  ]);

  assert.equal(result.code, 1);
  assert.equal(result.answer.error?.code, "Invalid");
  assert.equal(result.requests.length, 0);
});

test("starting_after in --input starts the walk there", async () => {
  const result = await cli([
    ...NATIVE,
    "--all",
    "--input",
    '{"starting_after":"p3"}',
  ]);

  assert.equal(result.code, 0);
  assert.deepEqual(itemIds(result), ["c1", "c2"]);
  assert.deepEqual(starts(result), ["p3"]);
});

test("a cursor from another read is refused", async () => {
  const first = await cli([
    "native",
    "dfyOrders",
    "--provider",
    "instantly",
    "--all",
    "--max-pages",
    "1",
  ]);

  const cursor = String(first.answer.meta.cursor);
  const result = await cli([...NATIVE, "--all", "--cursor", cursor]);

  assert.equal(result.code, 1);
  assert.equal(result.answer.error?.code, "Invalid");
  assert.equal(result.requests.length, 0);
});

test("a page without items fails with what was read", async () => {
  const result = await cli([...NATIVE, "--all"], {
    ...THREE,
    p2: {} as Page,
  });

  assert.equal(result.code, 1);
  assert.equal(result.answer.error?.code, "Provider");
  assert.match(result.answer.error?.message ?? "", /without an "items" list/u);
});

test("--max-requests stops the walk and the cursor resumes after what was printed", async () => {
  const stopped = await cli([
    ...NATIVE,
    "--all",
    "--jsonl",
    "--max-requests",
    "2",
  ]);

  assert.equal(stopped.code, 1);
  assert.equal(stopped.answer.error?.code, "RateLimited");
  assert.equal(stopped.requests.length, 2);

  // The six records of the two pages were printed, and the cursor is past them.
  assert.deepEqual(
    stopped.lines.map((line) => (JSON.parse(line) as { id: string }).id),
    ["a1", "a2", "a3", "b1", "b2", "b3"]
  );
  assert.equal(typeof stopped.answer.meta.cursor, "string");

  const rest = await cli([
    ...NATIVE,
    "--all",
    "--cursor",
    String(stopped.answer.meta.cursor),
  ]);

  assert.deepEqual(itemIds(rest), ["c1", "c2"]);
  assert.deepEqual(starts(rest), ["p3"]);
});

test("--all on memory is Unsupported", async () => {
  const out: string[] = [];

  const code = await run(["native", "x", "--all", "--provider", "memory"], {
    stderr: () => {},
    stdout: (text) => {
      out.push(text);
    },
  });

  assert.equal(code, 1);
  assert.equal(parse(out.join("\n")).error?.code, "Unsupported");
});
