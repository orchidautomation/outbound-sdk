import { run } from "outbound-sdk/cli";

import { outbound } from "./cli.ts";

// A record per line on stdout as each page arrives. The { meta, ok } summary
// is the last line on stderr. --limit stopped it while more exist, so it
// exits 3 and meta.cursor says where to resume.
await outbound("leads", "--jsonl", "--limit", "2");

// The cursor from that last stderr line, read the way a script would.
const lines: string[] = [];
const notes: string[] = [];

await run(["leads", "--jsonl", "--limit", "2"], {
  stderr: (note) => {
    notes.push(note);
  },
  stdout: (line) => {
    lines.push(line);
  },
});

// SAFETY: --jsonl prints the { meta, ok } line last on stderr, and a run --limit stopped carries a cursor.
const { meta } = JSON.parse(notes.at(-1) ?? "{}") as {
  meta: { cursor: string };
};

// The rest, from where the first run stopped: no lead twice.
await outbound("leads", "--jsonl", "--cursor", meta.cursor);

// Leads created since a time.
await outbound("leads", "--since", "2026-10-01", "--compact");

// A row for every sender the demo lists. The demo seeds no per-sender stats,
// so each shows 0 counts, the way a sender that sent nothing does.
await outbound("stats", "--scope", "sender");
