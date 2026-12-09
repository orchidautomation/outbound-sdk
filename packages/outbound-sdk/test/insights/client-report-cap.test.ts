// client_report under a request cap, on the combined Instantly + HeyReach
// fixture workspace the offline eval suite uses. A cap that stops it before
// the runway phase used to throw everything it had read away; the answer is
// now the campaigns it read, marked incomplete, with a note naming what the
// cap left out. The sweep takes every cap from 1 up to what the run costs.

import assert from "node:assert/strict";
import { test } from "node:test";

import { budget } from "../../src/budget/index.ts";
import { combine } from "../../src/combine/index.ts";
import { createOutbound, MemoryRateLimitStore } from "../../src/index.ts";
import type { CampaignStatus, OutboundApi } from "../../src/index.ts";
import type { ClientReport } from "../../src/insights/index.ts";
import { runInsightByName } from "../../src/insights/index.ts";
import { fixtureHandler } from "../helpers/adapter-suite.ts";
import { createClock } from "../helpers/clock.ts";
import { createFetch } from "../helpers/http.ts";
import { suite as heyreach } from "../heyreach/suite.ts";
import { suite as instantly } from "../instantly/suite.ts";
import { settled } from "./metered.ts";

const NOW = Date.UTC(2026, 10, 18, 12);
const suites = [instantly, heyreach];

const ALL = ["active", "paused", "completed"];

type Plugins = NonNullable<Parameters<typeof createOutbound>[0]["plugins"]>;

const workspace = (plugins: Plugins = []) => {
  const clock = createClock();
  const http = createFetch(fixtureHandler(suites, []));

  const outbound: OutboundApi = createOutbound({
    adapter: combine(suites.map((suite) => suite.make())),
    fetch: http.fetch,
    plugins,
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: clock.runtime,
    share: 1,
  });

  return { clock, http, outbound };
};

const report = async (
  statuses: readonly string[] | undefined,
  options: { readonly cap?: number; readonly viaBudget?: boolean }
) => {
  const { clock, http, outbound } = workspace(
    options.viaBudget === true && options.cap !== undefined
      ? [
          budget({
            maxRequests: options.cap,
            per: "run",
            setting: "--max-requests",
          }),
        ]
      : []
  );

  const run: { now: number; maxRequests?: number } = { now: NOW };

  if (options.cap !== undefined && options.viaBudget !== true) {
    run.maxRequests = options.cap;
  }

  const outcome = await clock.settle(
    settled(
      runInsightByName(
        outbound,
        "client_report",
        statuses === undefined ? {} : { statuses: [...statuses] },
        run
      )
    )
  );

  return { http, outbound, outcome };
};

const answerOf = (outcome: Awaited<ReturnType<typeof report>>["outcome"]) =>
  "rejected" in outcome
    ? null
    : { data: outcome.data as unknown as ClientReport, meta: outcome.meta };

/** What a run costs with no cap: the top of the sweep. */
const costOf = async (statuses: readonly string[] | undefined) => {
  const { http, outcome } = await report(statuses, {});

  assert.ok(!("rejected" in outcome), "the uncapped run answers");

  return http.requests.length;
};

const SWEEPS: readonly (readonly [string, readonly string[] | undefined])[] = [
  ["all statuses", ALL],
  ["completed only", ["completed"]],
  ["the default statuses", undefined],
];

const BAD = /nothing it read is returned|used its budget/u;

for (const [label, statuses] of SWEEPS) {
  for (const viaBudget of [false, true]) {
    test(`client_report keeps what it read at every cap (${label}, ${viaBudget ? "run budget" : "maxRequests"})`, async () => {
      const top = await costOf(statuses);

      for (let cap = 1; cap < top; cap += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each cap runs on its own instance
        const { outcome } = await report(statuses, { cap, viaBudget });
        const answer = answerOf(outcome);

        if (answer === null) {
          const { rejected } = outcome as { readonly rejected: Error };

          assert.match(
            rejected.message,
            /needs at least/u,
            `cap ${cap} refused without "needs at least": ${rejected.message}`
          );
          assert.doesNotMatch(rejected.message, BAD, `cap ${cap}`);
        } else {
          assert.equal(answer.meta.complete, false, `cap ${cap} complete`);
          assert.ok(
            answer.meta.notes.some((note) => /request cap|cap of/u.test(note)),
            `cap ${cap} notes: ${answer.meta.notes.join("\n")}`
          );
        }
      }
    });
  }
}

test("client_report at the caps the issue names answers instead of throwing", async () => {
  for (const [statuses, cap] of [
    [ALL, 12],
    [ALL, 20],
    [["completed"], 15],
    [["completed"], 20],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one instance each
    const { outcome } = await report(statuses, { cap });
    const answer = answerOf(outcome);

    assert.ok(
      answer !== null,
      `${statuses.join(",")} at ${cap}: ${"rejected" in outcome ? String(outcome.rejected) : ""}`
    );
    assert.equal(answer.meta.complete, false);
  }
});

test("a cap names the campaigns it left out and no total counts one it did not read", async () => {
  for (const cap of [30, 60]) {
    // oxlint-disable-next-line no-await-in-loop -- one instance each
    const { outbound, outcome } = await report(ALL, { cap });
    const answer = answerOf(outcome);

    assert.ok(answer !== null, `cap ${cap} answers`);

    const { data, meta } = answer;

    assert.equal(meta.complete, false);
    assert.ok(data.campaigns >= 1, `cap ${cap} read a campaign`);
    assert.equal(
      data.campaigns,
      data.campaignsRead - (data.campaignsLeftOut ?? []).length,
      "the campaigns counted are the ones listed minus the ones left out"
    );
    // At 30 the periods are cut; at 60 they finish and a later phase stops.
    assert.equal(
      (data.campaignsLeftOut ?? []).length > 0,
      cap === 30,
      `cap ${cap} left out ${(data.campaignsLeftOut ?? []).length}`
    );

    const note = meta.notes.find((each) =>
      each.startsWith("A request cap stopped client_report at")
    );

    assert.ok(note, meta.notes.join("\n"));

    for (const left of (data.campaignsLeftOut ?? []).slice(0, 10)) {
      assert.ok(
        note.includes(left.campaignName),
        `the note names ${left.campaignName}: ${note}`
      );
    }

    // The totals are the sum over the campaigns read, taken from the SDK's
    // own stats reads outside the insight.
    const leftOut = new Set(
      (data.campaignsLeftOut ?? []).map((l) => l.campaign)
    );

    const { outbound: reference, clock } = workspace();

    const listed = (
      await Promise.all(
        ALL.map((status) =>
          clock.settle(
            reference.campaigns
              .listAll({ status: status as CampaignStatus })
              .toArray()
          )
        )
      )
    ).flat();

    let sent = 0;

    for (const campaign of listed) {
      if (!leftOut.has(campaign.ref)) {
        // oxlint-disable-next-line no-await-in-loop -- reference reads
        const stats = await clock.settle(
          reference
            .campaign(campaign.ref)
            .stats({ from: data.period.from, to: data.period.to })
        );

        sent += stats.rows.reduce((total, row) => total + (row.sent ?? 0), 0);
      }
    }

    // `outbound` is only used to keep the capped instance alive for the run.
    assert.ok(outbound);
    assert.equal(data.totals.current.sent, sent, `cap ${cap} totals`);
  }
});

test("a section the cap never reached is null, not empty", async () => {
  const { outcome } = await report(ALL, { cap: 30 });
  const answer = answerOf(outcome);

  assert.ok(answer !== null);

  const { data } = answer;

  assert.equal(data.runningOutOfLeads, null);
  assert.equal(data.stalled, null);
  assert.equal(data.manySkippedLeads, null);
  assert.ok(
    data.leftOut.some((entry) =>
      /running out of leads: not read/iu.test(entry)
    ),
    data.leftOut.join("\n")
  );
  assert.ok(
    data.actions.every(
      (action) => action.kind !== "add_leads" && action.kind !== "check_stalled"
    )
  );
});

test("a cap that stops the periods at 0 campaigns read leaves the later sections null", async () => {
  const top = await costOf(ALL);
  let empty = 0;

  for (let cap = 1; cap < top; cap += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one instance each
    const { outcome } = await report(ALL, { cap });
    const answer = answerOf(outcome);

    if (
      answer !== null &&
      answer.data.campaigns === 0 &&
      answer.data.campaignsRead > 0
    ) {
      empty += 1;

      const { data } = answer;

      assert.equal(data.runningOutOfLeads, null, `cap ${cap} runway`);
      assert.equal(data.stalled, null, `cap ${cap} stalled`);
      assert.equal(data.manySkippedLeads, null, `cap ${cap} skipped`);
      assert.ok(
        data.leftOut.some((entry) =>
          /running out of leads: not read/iu.test(entry)
        ) &&
          data.leftOut.some((entry) =>
            /many skipped leads: not read/iu.test(entry)
          ),
        `cap ${cap}: ${data.leftOut.join("\n")}`
      );
    }
  }

  assert.ok(empty > 0, "some cap stops the periods before any campaign");
});

test("toolsLeftOut keeps a tool whose totals a cap stopped", async () => {
  const top = await costOf(["completed"]);
  let stopped = 0;

  for (let cap = 1; cap < top; cap += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one instance each
    const { outcome } = await report(["completed"], { cap });
    const answer = answerOf(outcome);

    const entry = (answer?.data.toolsLeftOut ?? []).find((tool) =>
      tool.tool.startsWith("instantly")
    );

    if (entry?.counts === null) {
      stopped += 1;

      assert.ok(
        answer?.meta.notes.some(
          (note) =>
            note.startsWith(
              "A request cap stopped the read of the workspace totals of"
            ) && note.includes("instantly")
        ),
        `cap ${cap}: ${answer?.meta.notes.join("\n")}`
      );
    }
  }

  assert.ok(stopped > 0, "some cap stops the left-out tool's totals");
});

test("uncapped client_report is unchanged and names no campaign left out", async () => {
  for (const statuses of [undefined, ALL]) {
    // oxlint-disable-next-line no-await-in-loop -- one instance each
    const { outcome } = await report(statuses, {});
    const answer = answerOf(outcome);

    assert.ok(answer !== null);
    assert.equal(answer.meta.complete, true);
    assert.deepEqual(answer.data.campaignsLeftOut, []);
    assert.equal(answer.data.campaigns, answer.data.campaignsRead);
  }
});
