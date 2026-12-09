// OUT-239: the CLI refuses input it would otherwise misread. Each test is
// built from a red-team repro: extra positionals, unknown config keys,
// cursors reused with other filters, and a partial campaign name.

import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { run } from "../src/cli/index.ts";
import { demoData, memory } from "../src/memory/index.ts";

const NOW = "2026-10-08T12:00:00.000Z";

const plain = () =>
  memory({ data: demoData({ now: NOW }), workspaceId: "acme" });

// The ids become numbers and the adapter a vendor with numeric ids, so a
// name is looked up as a name, as it is on Smartlead.
const numbered = (
  names: Readonly<Record<string, string>> = {},
  provider = "smartlead"
) => {
  const data = demoData({ now: NOW });

  const ids: Record<string, string> = {
    cmp_agencies: "102",
    cmp_founders: "101",
  };

  const renumber = <Item extends { readonly campaignId?: string | undefined }>(
    records: readonly Item[] = []
  ) =>
    records.map((record) => ({
      ...record,
      campaignId:
        record.campaignId === undefined
          ? undefined
          : (ids[record.campaignId] ?? record.campaignId),
    }));

  return memory({
    data: {
      ...data,
      campaigns: (data.campaigns ?? []).map((campaign) => ({
        ...campaign,
        id: ids[campaign.id] ?? campaign.id,
        name: names[campaign.id] ?? campaign.name ?? "",
      })),
      leads: renumber(data.leads),
      messages: renumber(data.messages),
      stats: renumber(data.stats),
    },
    name: provider,
    workspaceId: "acme",
  });
};

const cli = async (
  argv: readonly string[],
  adapter: ReturnType<typeof plain> = plain()
) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    adapter,
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
  });

  const text = out.join("\n");

  return {
    code,
    err: err.join("\n"),
    json: () =>
      JSON.parse(text) as {
        ok: boolean;
        data: { items: { ref: string; campaignRef: string }[] };
        error?: { code: string; message: string };
        meta: { complete: boolean; cursor?: string; notes: string[] };
      },
    out: text,
  };
};

// 1. Extra positionals ------------------------------------------------------

test("a command that takes no argument refuses one instead of answering for the workspace", async () => {
  for (const [argv, say] of [
    [
      ["stats", "cmp_agencies"],
      /stats takes no argument.*campaign <id> --stats/u,
    ],
    [
      ["leads", "cmp_agencies"],
      /leads takes no argument.*--campaign cmp_agencies/u,
    ],
    [
      ["replies", "positive"],
      /replies takes no argument.*--category positive/u,
    ],
    [["campaigns", "x"], /campaigns takes no argument/u],
    [["senders", "x"], /senders takes no argument/u],
    [["limits", "x"], /limits takes no argument/u],
    [["providers", "x"], /providers takes no argument/u],
  ] as const) {
    const result = await cli([...argv, "--compact"]);
    assert.equal(result.code, 1, argv.join(" "));
    assert.match(result.err, say, argv.join(" "));
    assert.equal(result.json().ok, false);
  }
});

test("campaign matching normalizes Unicode names for lookup and search", async () => {
  const data = demoData({ now: NOW });

  const campaigns = (data.campaigns ?? []).map((campaign) =>
    campaign.id === "cmp_founders"
      ? { ...campaign, name: "Café founders".normalize("NFD") }
      : campaign
  );

  const adapter = memory({ data: { ...data, campaigns }, workspaceId: "acme" });

  const lookup = await cli(
    ["leads", "--campaign", "CAFÉ FOUNDERS", "--compact"],
    adapter
  );

  assert.equal(lookup.code, 0);
  assert.ok(lookup.json().data.items.length > 0);
  assert.ok(
    lookup
      .json()
      .data.items.every((lead) => lead.campaignRef.includes("cmp_founders"))
  );

  const search = await cli(
    ["campaigns", "--search", "CAFÉ FOUNDERS", "--compact"],
    adapter
  );

  assert.equal(search.code, 0);
  assert.deepEqual(
    (search.json().data.items as unknown as { name: string }[]).map(
      (campaign) => campaign.name
    ),
    ["Café founders"]
  );

  const compatibility = await cli(
    ["campaigns", "--search", "Ｑ４ ＳＡＡＳ ＦＯＵＮＤＥＲＳ", "--compact"],
    plain()
  );

  assert.equal(compatibility.code, 0);
  assert.equal(compatibility.json().data.items.length, 1);
});

test("numeric campaign names resolve, but refuse a collision with a vendor id", async () => {
  for (const provider of ["smartlead", "heyreach", "emailbison"]) {
    const named = await cli(
      ["campaign", "2026", "--compact"],
      numbered({ cmp_founders: "2026" }, provider)
    );

    assert.equal(named.code, 0, provider);
    assert.equal(
      (JSON.parse(named.out) as { data: { ref: string } }).data.ref,
      `${provider}:acme:101`
    );
  }

  const collision = await cli(
    ["campaign", "102", "--compact"],
    numbered({ cmp_founders: "102" })
  );

  assert.equal(collision.code, 1);
  assert.match(collision.err, /matches both campaign id .* and name/u);
  assert.equal(collision.json().error?.code, "Invalid");

  const id = await cli(["campaign", "102", "--compact"], numbered());
  assert.equal(id.code, 0);
  assert.match(id.out, /Agency owners/u);

  const missing = await cli(["campaign", "2027", "--compact"], numbered());
  assert.equal(missing.code, 1);
  assert.equal(missing.json().error?.code, "NotFound");
});

test("a command that takes one argument refuses a second, and still takes one", async () => {
  const two = await cli(["campaign", "cmp_founders", "cmp_agencies"]);
  assert.equal(two.code, 1);
  assert.match(two.err, /campaign takes one argument, not 2/u);

  const one = await cli(["campaign", "cmp_founders", "--compact"]);
  assert.equal(one.code, 0);

  for (const argv of [
    ["thread", "a", "b"],
    ["health", "a", "b"],
    ["person", "a@b.co", "c@d.co"],
    ["tool", "campaign_overview", "x"],
    ["insight", "campaign_scorecard", "x"],
    ["native", "a", "b"],
  ]) {
    const result = await cli(argv);
    assert.equal(result.code, 1, argv.join(" "));
    assert.match(result.err, /takes one argument/u, argv.join(" "));
  }
});

test("commands with an optional name still run bare, and help takes what it likes", async () => {
  assert.equal((await cli(["insight", "--compact"])).code, 0);
  assert.equal((await cli(["native", "--compact"])).code, 0);
  assert.equal((await cli(["help", "leads"])).code, 0);
});

// 2. Unknown config keys ----------------------------------------------------

const configFile = async (body: string): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), "outbound-config-"));
  const file = path.join(directory, "outbound.config.mjs");
  await writeFile(file, body);

  return file;
};

const redactSource = pathToFileURL(
  path.resolve(import.meta.dirname, "../src/redact/index.ts")
).href;

test("a misspelled config key is refused, so redact cannot silently be off", async () => {
  const file = await configFile(
    `import { redact } from ${JSON.stringify(redactSource)};\nexport default { plugin: [redact()] };\n`
  );

  const result = await cli([
    "leads",
    "--config",
    file,
    "--limit",
    "1",
    "--compact",
  ]);

  assert.equal(result.code, 1);
  assert.match(
    result.err,
    /plugin is not a config key.*Did you mean "plugins"/u
  );
  assert.doesNotMatch(result.out, /person1@example\.com/u);

  const lead = await configFile("export default { leadField: {} };\n");
  const second = await cli(["leads", "--config", lead, "--compact"]);
  assert.match(
    second.err,
    /leadField is not a config key.*Did you mean "leadFields"/u
  );

  const plural = await configFile("export default { adaptersx: [] };\n");
  const third = await cli(["leads", "--config", plural, "--compact"]);
  assert.equal(third.code, 1);
  assert.equal(third.json().error?.code, "Invalid");
  assert.match(
    third.err,
    /adaptersx is not a config key.*Did you mean "adapters"/u
  );
});

test("a config whose default export is not an object says so, not that it has no default", async () => {
  const number = await configFile("export default 42;\n");
  const result = await cli(["leads", "--config", number, "--compact"]);
  assert.equal(result.code, 1);
  assert.match(
    result.err,
    /default export of the config file .* must be an object, not a number/u
  );

  const none = await configFile("export const plugins = [];\n");
  assert.match(
    (await cli(["leads", "--config", none, "--compact"])).err,
    /has no default export/u
  );
});

test("a config with only documented keys still loads", async () => {
  const file = await configFile(
    `import { redact } from ${JSON.stringify(redactSource)};\nexport default { plugins: [redact()], leadFields: {} };\n`
  );

  const result = await cli([
    "leads",
    "--config",
    file,
    "--limit",
    "1",
    "--compact",
  ]);

  assert.equal(result.code, 3);
  assert.doesNotMatch(result.out, /person1@example\.com/u);
});

// 3. Cursors bound to their filters -----------------------------------------

test("a cursor is refused with filters other than the ones it was made with", async () => {
  const first = await cli([
    "leads",
    "--campaign",
    "cmp_founders",
    "--limit",
    "1",
    "--compact",
  ]);

  const { cursor } = first.json().meta;
  assert.ok(cursor, "the first page leaves a cursor");

  for (const filters of [
    [],
    ["--campaign", "cmp_agencies"],
    ["--campaign", "cmp_founders", "--since", "2026-09-01"],
  ]) {
    const other = await cli([
      "leads",
      ...filters,
      "--cursor",
      cursor,
      "--compact",
    ]);

    assert.equal(other.code, 1, filters.join(" "));
    assert.match(
      other.err,
      /cursor was made with different filters/u,
      filters.join(" ")
    );
  }

  const same = await cli([
    "leads",
    "--campaign",
    "cmp_founders",
    "--cursor",
    cursor,
    "--compact",
  ]);

  assert.equal(same.code, 0);
  assert.ok(same.json().data.items.length > 0);
  assert.ok(
    same
      .json()
      .data.items.every((lead) => lead.campaignRef.includes("cmp_founders"))
  );
});

const oldCursor = (action: string) =>
  Buffer.from(
    JSON.stringify({ a: action, n: 1, p: "memory", v: 1, w: "acme" })
  ).toString("base64url");

test("a cursor made before cursors carried their filters still resumes its listing", async () => {
  // Written by hand as the old encoder wrote it, as a saved sync checkpoint holds it.
  const result = await cli([
    "leads",
    "--cursor",
    oldCursor("leads.list"),
    "--compact",
  ]);

  assert.equal(result.code, 0);
  assert.equal(result.json().data.items.length > 0, true);

  const skipped = await cli(["leads", "--compact"]);
  assert.equal(
    result.json().data.items[0]?.ref,
    skipped.json().data.items[1]?.ref
  );
});

test("a cursor made before filters were bound is still refused for another listing", async () => {
  const result = await cli([
    "leads",
    "--cursor",
    oldCursor("replies.list"),
    "--compact",
  ]);

  assert.equal(result.code, 1);
  assert.match(
    result.err,
    /cursor is not valid for leads\.list \(it belongs to replies\.list\)/u
  );
});

// 4. A partial name says which campaign it found ----------------------------

test("a partial campaign name says which campaign it matched, an exact one does not", async () => {
  const partial = await cli(
    ["campaign", "Agency", "--stats", "--compact"],
    numbered()
  );

  assert.equal(partial.code, 0);

  const [note] = partial.json().meta.notes;
  assert.match(
    note ?? "",
    /"Agency" matched "Agency owners" \(smartlead:acme:102\) by a word of its name/u
  );
  assert.match(partial.err, /matched "Agency owners"/u);

  const inside = await cli(
    ["leads", "--campaign", "gency", "--compact"],
    numbered()
  );

  assert.match(
    inside.json().meta.notes.join("\n"),
    /"gency" matched "Agency owners".*by part of its name/u
  );

  const replies = await cli(
    ["replies", "--campaign", "Agency", "--compact"],
    numbered()
  );

  assert.match(
    replies.json().meta.notes.join("\n"),
    /matched "Agency owners"/u
  );

  const exact = await cli(
    ["campaign", "agency owners", "--stats", "--compact"],
    numbered()
  );

  // Only the sentence saying what the stats count, no name-match note.
  assert.deepEqual(
    exact.json().meta.notes.filter((each) => !each.startsWith("Reply counts")),
    []
  );
  assert.equal(exact.err.includes("matched"), false);

  const byId = await cli(
    ["campaign", "102", "--stats", "--compact"],
    numbered()
  );

  assert.deepEqual(
    byId.json().meta.notes.filter((each) => !each.startsWith("Reply counts")),
    []
  );
});

test("a tool given a partial campaign name says which campaign it matched", async () => {
  const result = await cli(
    ["tool", "campaign_setup", "--input", '{"campaign":"Agency"}', "--compact"],
    numbered()
  );

  assert.equal(result.code, 0);
  assert.match(
    result.json().meta.notes.join("\n"),
    /"Agency" matched "Agency owners" \(smartlead:acme:102\)/u
  );
});

test("a partial name says so when campaign reads several sections at once", async () => {
  const result = await cli(
    ["campaign", "Agency", "--stats", "--settings", "--compact"],
    numbered()
  );

  assert.equal(result.code, 0);
  assert.match(result.json().meta.notes.join("\n"), /matched "Agency owners"/u);
});
