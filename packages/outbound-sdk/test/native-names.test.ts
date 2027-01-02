import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, defineNative } from "../src/index.ts";
import { createFetch, json, testAdapter } from "./helpers/http.ts";

const NATIVE = defineNative({
  events: {
    description: "Events.",
    method: "GET",
    names: {
      field: "kind",
      into: "kind_name",
      list: "items",
      values: { "1": "login", "2": "export" },
    },
    params: {
      filter: {
        description: "A filter.",
        in: "query",
        note: "events: filter may be ignored.",
        type: "string",
      },
    },
    path: "/events",
  },
});

const read = async (body: unknown) => {
  const http = createFetch(() => json(body));

  const outbound = createOutbound({
    adapter: {
      ...testAdapter({ capabilities: { native: true } }),
      native: NATIVE,
    },
    fetch: http.fetch,
  });

  return await outbound.native.reads.events();
};

test("names: a code gets its name, an unknown or missing code gets null, and the list's other keys stay", async () => {
  const result = await read({
    items: [{ kind: 1 }, { kind: 7 }, { other: true }, { kind: null }],
    next: "abc",
  });

  assert.deepEqual(result.data, {
    items: [
      { kind: 1, kind_name: "login" },
      { kind: 7, kind_name: null },
      { kind_name: null, other: true },
      { kind: null, kind_name: null },
    ],
    next: "abc",
  });
});

test("names: a key the vendor sent is kept, and an inherited property is not a name", async () => {
  const result = await read({
    items: [{ kind: 1, kind_name: "theirs" }, { kind: "constructor" }],
  });

  assert.deepEqual(result.data, {
    items: [
      { kind: 1, kind_name: "theirs" },
      { kind: "constructor", kind_name: null },
    ],
  });
});

test("names: a response that is not a list of items comes back unchanged", async () => {
  for (const body of [
    { items: "none" },
    { items: { kind: 1 } },
    { rows: [{ kind: 1 }] },
    [{ kind: 1 }],
    { items: ["text", 3, null, [1]] },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one case at a time keeps the failure readable.
    assert.deepEqual((await read(body)).data, body, JSON.stringify(body));
  }
});

test("names: the input is not modified", async () => {
  const body = { items: [{ kind: 2 }] };
  await read(body);
  assert.deepEqual(body, { items: [{ kind: 2 }] });
});
