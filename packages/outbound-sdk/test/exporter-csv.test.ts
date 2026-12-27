import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { exporter } from "../src/exporter/index.ts";
import { createOutbound } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";

const dir = mkdtempSync(path.join(tmpdir(), "outbound-csv-"));

after(() => rmSync(dir, { force: true, recursive: true }));

const outbound = createOutbound({
  adapter: memory(),
  plugins: [exporter()],
});

test("CSV export neutralizes spreadsheet formulas in string cells", async () => {
  const file = path.join(dir, "formulas.csv");

  await outbound.export(
    [
      {
        at: "@cmd",
        cr: "\rcmd",
        equals: '=HYPERLINK("https://example.com","click")',
        lf: "\ncmd",
        minus: "-1+1",
        normal: "Jane",
        plus: "+SUM(A1:A2)",
        tab: "\tcmd",
      },
    ],
    {
      columns: ["equals", "plus", "minus", "at", "tab", "cr", "lf", "normal"],
      to: file,
    }
  );

  assert.equal(
    readFileSync(file, "utf-8"),
    [
      "equals,plus,minus,at,tab,cr,lf,normal",
      '"\'=HYPERLINK(""https://example.com"",""click"")",\'+SUM(A1:A2),\'-1+1,\'@cmd,\'\tcmd,"\'\rcmd","\'\ncmd",Jane',
      "",
    ].join("\n")
  );
});

test("CSV export leaves numbers, booleans, nulls, JSON text and normal quoting unchanged", async () => {
  const file = path.join(dir, "normal.csv");

  await outbound.export(
    [
      {
        boolean: true,
        count: 42,
        empty: null,
        name: "Jane",
        negative: -5,
        note: 'He said "hello", then left\nNext line',
        object: { phone: "555-0100" },
        tags: ["a", "b"],
      },
    ],
    {
      columns: [
        "negative",
        "count",
        "boolean",
        "empty",
        "name",
        "note",
        "object",
        "tags",
      ],
      to: file,
    }
  );

  assert.equal(
    readFileSync(file, "utf-8"),
    [
      "negative,count,boolean,empty,name,note,object,tags",
      '-5,42,true,,Jane,"He said ""hello"", then left\nNext line","{""phone"":""555-0100""}","[""a"",""b""]"',
      "",
    ].join("\n")
  );
});

test("CSV export keeps phone numbers and signed numbers held as strings", async () => {
  const file = path.join(dir, "phones.csv");

  await outbound.export(
    [
      { value: "+15550100" },
      { value: "+1 (555) 010-0100" },
      { value: "-5.25" },
      { value: "+1+cmd" },
      { value: "-1+1" },
      { value: "+1\n=cmd" },
    ],
    { to: file }
  );

  assert.equal(
    readFileSync(file, "utf-8"),
    [
      "value",
      "+15550100",
      "+1 (555) 010-0100",
      "-5.25",
      "'+1+cmd",
      "'-1+1",
      '"\'+1\n=cmd"',
      "",
    ].join("\n")
  );
});

test("CSV export neutralizes formula-like column names in the header", async () => {
  const file = path.join(dir, "header.csv");

  await outbound.export([{ "=cmd": "value" }], {
    columns: ["=cmd"],
    to: file,
  });

  assert.equal(readFileSync(file, "utf-8"), "'=cmd\nvalue\n");
});

test("JSON Lines export leaves formula-like strings unchanged", async () => {
  const file = path.join(dir, "formulas.jsonl");

  const row = {
    at: "@cmd",
    cr: "\rcmd",
    equals: '=HYPERLINK("https://example.com","click")',
    lf: "\ncmd",
    minus: "-1+1",
    plus: "+SUM(A1:A2)",
    tab: "\tcmd",
  };

  await outbound.export([row], { to: file });

  assert.deepEqual(JSON.parse(readFileSync(file, "utf-8").trim()), row);
});
