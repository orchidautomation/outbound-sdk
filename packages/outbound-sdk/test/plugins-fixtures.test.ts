import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { fixtures } from "../src/fixtures/index.ts";
import { createOutbound } from "../src/index.ts";
import type { OutboundPlugin } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import type { MemoryData } from "../src/memory/index.ts";

const folders: string[] = [];

const folder = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "outbound-fixtures-"));
  folders.push(dir);

  return dir;
};

after(() => {
  for (const dir of folders) {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("fixture placeholders stay joined across recorder instances", async () => {
  const dir = folder();

  const fixtureData: MemoryData = {
    campaigns: [{ id: "c1", name: "One" }],
    messages: [
      {
        campaignId: "c1",
        direction: "out",
        id: "m1",
        senderId: "mailbox.b@agency.example",
        sentAt: "2026-11-10T10:00:00.000Z",
      },
    ],
    senders: [
      { id: "mailbox.a@agency.example" },
      { id: "mailbox.b@agency.example" },
    ],
  };

  const record = () =>
    createOutbound({
      adapter: memory({ data: fixtureData }),
      plugins: [fixtures({ dir, mode: "record" })],
    });

  await record().senders.list();
  await record().messages.list();

  const replay = createOutbound({
    adapter: memory({ data: {} }),
    plugins: [fixtures({ dir, mode: "replay" })],
  });

  const senders = (await replay.senders.list()).items;
  const messages = (await replay.messages.list()).items;

  assert.equal(messages[0]?.senderRef, senders[1]?.ref);
  assert.notEqual(messages[0]?.senderRef, senders[0]?.ref);
  assert.notEqual(senders[0]?.ref, senders[1]?.ref);

  const saved = readdirSync(dir).map((file) =>
    readFileSync(path.join(dir, file), "utf-8")
  );

  assert.ok(
    saved.every(
      (source) =>
        !source.includes("mailbox.a@agency.example") &&
        !source.includes("mailbox.b@agency.example")
    ),
    "recorded files contain only placeholder addresses"
  );
});

test("fixtures replay saved notes and ignore invalid notes", async () => {
  const dir = folder();
  const note = "Bodies in this listing are excerpts; 3 were cut short.";

  const adapterNote: OutboundPlugin = {
    name: "adapter-note",
    wrap: async (operation, next) => ({
      ...(await next(operation)),
      evidence: "sampled",
      notes: [note],
    }),
  };

  const recording = createOutbound({
    adapter: memory({ data: { campaigns: [{ id: "c1", name: "One" }] } }),
    plugins: [fixtures({ dir, mode: "record" }), adapterNote],
  });

  const recorded = await recording.campaigns.list();
  const [name] = readdirSync(dir);
  assert.ok(name);
  const file = path.join(dir, name);

  const replay = () =>
    createOutbound({
      adapter: memory({ data: {} }),
      plugins: [fixtures({ dir, mode: "replay" })],
    });

  assert.deepEqual((await replay().campaigns.list()).meta.notes, [note]);

  const fixture = JSON.parse(readFileSync(file, "utf-8")) as Record<
    string,
    unknown
  >;

  fixture.notes = [42];
  writeFileSync(file, JSON.stringify(fixture));
  assert.deepEqual((await replay().campaigns.list()).meta.notes, []);

  delete fixture.notes;
  writeFileSync(file, JSON.stringify(fixture));
  assert.deepEqual((await replay().campaigns.list()).meta.notes, []);
  assert.deepEqual(recorded.meta.notes, [note]);
});
