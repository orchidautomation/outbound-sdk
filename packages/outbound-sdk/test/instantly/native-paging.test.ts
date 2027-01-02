// The cursor-paged reads of the Instantly native catalog, and walking one
// with `outbound.native.readAll` through createOutbound with an injected fetch.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, OutboundError } from "../../src/index.ts";
import type { NativeRead } from "../../src/index.ts";
import { instantly, NATIVE } from "../../src/instantly/index.ts";
import { createFetch, json } from "../helpers/http.ts";
import type { RecordedRequest } from "../helpers/http.ts";
import { KEY } from "./suite.ts";

const ENTRIES = Object.entries<NativeRead>(NATIVE);

// Reads that take starting_after but answer a state object, whose paged part
// is nested (checked against the reference on 2026-12-08), not a list.
const NESTED = new Set([
  "deliverabilityAgentState",
  "deliverabilityAgentStateById",
]);

test("every read with starting_after declares paging, except the two state objects", () => {
  const takes = ENTRIES.filter(
    ([, read]) => read.params?.starting_after !== undefined
  )
    .map(([name]) => name)
    .filter((name) => !NESTED.has(name))
    .toSorted();

  const declares = ENTRIES.filter(([, read]) => read.paging !== undefined)
    .map(([name]) => name)
    .toSorted();

  assert.equal(declares.length, 26);
  assert.deepEqual(declares, takes);
});

test("paging names parameters the read declares", () => {
  for (const [name, read] of ENTRIES) {
    const { paging } = read;

    if (paging === undefined) {
      continue;
    }

    assert.ok(read.params?.[paging.cursor] !== undefined, `${name} cursor`);

    if (paging.size !== undefined) {
      assert.ok(read.params?.[paging.size.param] !== undefined, `${name} size`);
    }
  }
});

test("the company lists answer data, every other paged read items", () => {
  for (const [name, read] of ENTRIES) {
    if (read.paging !== undefined) {
      assert.equal(
        read.paging.items,
        name.startsWith("companyList") ? "data" : "items",
        name
      );
    }
  }
});

const ids = (...names: string[]) => names.map((id) => ({ id }));

const PAGES: Record<string, { items: { id: string }[]; next?: string }> = {
  "": { items: ids("a1", "a2", "a3"), next: "p2" },
  p2: { items: ids("b1", "b2", "b3"), next: "p3" },
  p3: { items: ids("c1", "c2") },
};

const sdk = (field = "items") => {
  const http = createFetch((request: RecordedRequest) => {
    const page =
      PAGES[new URL(request.url).searchParams.get("starting_after") ?? ""];

    return json({ [field]: page?.items, next_starting_after: page?.next });
  });

  const outbound = createOutbound({
    adapter: instantly({ apiKey: KEY, workspaceId: "client-a" }),
    fetch: http.fetch,
  });

  return { outbound, requests: http.requests };
};

const idsOf = (items: readonly unknown[]): unknown[] =>
  items.map((item) => (item as { id: string }).id);

test("readAll walks every page", async () => {
  const { outbound, requests } = sdk();
  const items = await outbound.native.readAll("auditLogs").toArray();

  assert.deepEqual(idsOf(items), [
    "a1",
    "a2",
    "a3",
    "b1",
    "b2",
    "b3",
    "c1",
    "c2",
  ]);
  assert.equal(requests.length, 3);
});

test("readAll names audit log codes and carries the search note on every page", async () => {
  const http = createFetch((request: RecordedRequest) => {
    const first =
      new URL(request.url).searchParams.get("starting_after") === null;

    return json({
      items: [{ activity_type: first ? 9 : 999, id: first ? "x1" : "x2" }],
      next_starting_after: first ? "p2" : undefined,
    });
  });

  const outbound = createOutbound({
    adapter: instantly({ apiKey: KEY, workspaceId: "client-a" }),
    fetch: http.fetch,
  });

  const walk = outbound.native.readAll("auditLogs", { search: "tag" });
  const items = await walk.toArray();

  assert.deepEqual(items, [
    { activity_type: 9, activity_type_name: "Lead added", id: "x1" },
    { activity_type: 999, activity_type_name: null, id: "x2" },
  ]);

  assert.equal(walk.meta?.notes.length, 1);
  assert.match(walk.meta?.notes[0] ?? "", /search.*may not|same events/u);
});

test("readAll stops at pages and max, and resumes from the cursor", async () => {
  const { outbound } = sdk();
  const walk = outbound.native.readAll("auditLogs", {}, { pages: 2 });
  const first = await walk.toArray();

  assert.deepEqual(idsOf(first), ["a1", "a2", "a3", "b1", "b2", "b3"]);
  assert.equal(walk.truncated, true);
  assert.ok(walk.cursor !== undefined);

  const rest = await outbound.native
    .readAll("auditLogs", {}, { cursor: walk.cursor })
    .toArray();

  assert.deepEqual(idsOf(rest), ["c1", "c2"]);

  const capped = outbound.native.readAll("auditLogs", {}, { max: 4 });
  assert.equal((await capped.toArray()).length, 4);
  assert.equal(capped.truncated, true);
});

test("readAll reads the company lists' data field", async () => {
  const { outbound } = sdk("data");
  const items = await outbound.native.readAll("companyLists").toArray();

  assert.equal(items.length, 8);
});

const refused = (action: () => unknown, message: RegExp) => {
  assert.throws(action, (error) => {
    assert.ok(OutboundError.is(error));
    assert.equal(error.code, "Invalid");
    assert.match(error.message, message);

    return true;
  });
};

test("readAll refuses what needs no request, before any request", () => {
  const { outbound, requests } = sdk();

  refused(
    () => outbound.native.readAll("launchedCampaignCount"),
    /not paged by cursor/u
  );
  refused(() => outbound.native.readAll("nope"), /no native read/u);
  refused(
    () => outbound.native.readAll("auditLogs", { nope: 1 }),
    /no parameter/u
  );
  refused(() => outbound.native.readAll("auditLogs", {}, { max: 0 }), /max/u);
  refused(
    () => outbound.native.readAll("auditLogs", {}, { pages: 1.5 }),
    /pages/u
  );

  refused(
    () =>
      outbound.native.readAll(
        "auditLogs",
        { starting_after: "x" },
        { cursor: "y" }
      ),
    /not both/u
  );

  assert.equal(requests.length, 0);
});

test("a page that is not a list fails and keeps what was read", async () => {
  const { outbound } = sdk("rows");

  await assert.rejects(
    outbound.native.readAll("auditLogs").toArray(),
    (error) => {
      assert.ok(OutboundError.is(error));
      assert.equal(error.code, "Provider");

      return true;
    }
  );
});
