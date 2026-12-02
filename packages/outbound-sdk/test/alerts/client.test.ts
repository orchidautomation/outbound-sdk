// Alerts name their client, and `clients.of` answers with the same rules
// (OUT-261). Expected values come from the rules written here.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  alerts,
  checkRule,
  evaluateCheck,
  memoryAlertDedupe,
  senderNotActive,
} from "../../src/alerts/index.ts";
import type { Alert, AlertRule } from "../../src/alerts/index.ts";
import { clients, UNASSIGNED } from "../../src/clients/index.ts";
import type { ClientRule } from "../../src/clients/index.ts";
import { createOutbound } from "../../src/index.ts";
import { memory } from "../../src/memory/index.ts";

const data = {
  campaigns: [
    { id: "c1", name: "One", status: "active" as const, tags: ["acme"] },
    { id: "c2", name: "Globex: two", status: "active" as const },
    { id: "c3", name: "Three", status: "active" as const },
  ],
  leads: [{ campaignId: "c1", email: "p@x.example.com", id: "l1" }],
  senders: [
    { address: "a@x.example.com", id: "s1", status: "disconnected" as const },
  ],
};

const RULES: readonly ClientRule[] = [
  { campaignTag: "acme", client: "Acme" },
  { campaignName: /^Globex:/u, client: "Globex" },
];

const adapter = () => memory({ data, workspaceId: "agency" });

// Fires for every campaign and every lead, so each record's client shows.
const everyRecord: AlertRule = {
  check: (record) =>
    "ref" in record && ("tags" in record || "email" in record)
      ? {
          message: "seen",
          rule: "seen",
          subject: record.ref,
          threshold: null,
          value: null,
        }
      : null,
  name: "seen",
};

const routed = (fired: readonly Alert[]) =>
  fired.map((alert) => [alert.subject, alert.client]);

const CAMPAIGNS = [
  ["memory:agency:c1", "Acme"],
  ["memory:agency:c2", "Globex"],
  ["memory:agency:c3", UNASSIGNED],
];

for (const order of ["clients first", "alerts first"] as const) {
  test(`an alert carries its record's client, with ${order}`, async () => {
    const fired: Alert[] = [];

    const watching = alerts({
      notify: (found) => {
        fired.push(...found);
      },
      rules: [everyRecord],
    });

    const tagging = clients({ rules: RULES });

    const outbound = createOutbound({
      adapter: adapter(),
      plugins:
        order === "clients first" ? [tagging, watching] : [watching, tagging],
    });

    // A lead first: its campaign has not been read, so it must be looked up.
    await outbound.leads.list();
    await outbound.alerts.flush();
    assert.deepEqual(
      routed(fired).filter(([subject]) => subject === "memory:agency:l1"),
      [["memory:agency:l1", "Acme"]]
    );

    fired.length = 0;
    await outbound.campaigns.list();
    await outbound.alerts.flush();
    assert.deepEqual(routed(fired), CAMPAIGNS);
  });
}

test("with dedupe, the alert keeps its client and its key stays rule|subject|value", async () => {
  const keys: string[] = [];
  const store = memoryAlertDedupe();
  const fired: Alert[] = [];

  const outbound = createOutbound({
    adapter: adapter(),
    plugins: [
      clients(),
      alerts({
        dedupe: {
          add: (key) => {
            keys.push(key);

            return store.add(key);
          },
          has: store.has,
        },
        notify: (found) => {
          fired.push(...found);
        },
        rules: [senderNotActive()],
      }),
    ],
  });

  await outbound.senders.list();
  await outbound.alerts.flush();

  // Without client rules, one workspace is one client. The other fields are
  // exactly what they were.
  assert.deepEqual(fired, [
    {
      client: "agency",
      message: "Sender is disconnected",
      rule: "sender-not-active",
      subject: "memory:agency:s1",
      subjectName: "a@x.example.com",
      threshold: "active",
      value: "disconnected",
    },
  ]);
  assert.deepEqual(keys, ["sender-not-active|memory:agency:s1|disconnected"]);
});

test("without clients(), an alert has no client property", async () => {
  const fired: Alert[] = [];

  const outbound = createOutbound({
    adapter: adapter(),
    plugins: [
      alerts({
        notify: (found) => {
          fired.push(...found);
        },
        rules: [senderNotActive()],
      }),
    ],
  });

  const page = await outbound.senders.list();
  await outbound.alerts.flush();

  assert.equal(fired.length, 1);

  for (const alert of [...fired, ...outbound.alerts.evaluate(page.items)]) {
    assert.equal(Object.hasOwn(alert, "client"), false);
  }
});

test("evaluate() takes the client from the record, over one a rule set", async () => {
  const outbound = createOutbound({
    adapter: adapter(),
    plugins: [
      clients({ rules: RULES }),
      alerts({
        notify: () => {
          // Only evaluate is under test.
        },
        rules: [
          checkRule(
            { metric: "sender_status", op: "!=", value: "active" },
            { client: "Initech" }
          ),
        ],
      }),
    ],
  });

  const senders = await outbound.senders.list();

  // The sender matches no rule, so it is unassigned, whatever the check was told.
  assert.deepEqual(routed(outbound.alerts.evaluate(senders.items)), [
    ["memory:agency:s1", UNASSIGNED],
  ]);
});

test("a check's breach names the row's client, else the client the read was said to be", async () => {
  const check = {
    metric: "sender_status",
    op: "!=",
    value: "active",
  } as const;

  const tagged = createOutbound({ adapter: adapter(), plugins: [clients()] });
  const bare = createOutbound({ adapter: adapter() });
  const from = await tagged.senders.list();
  const plain = await bare.senders.list();

  assert.deepEqual(routed(evaluateCheck(check, from).breaches), [
    ["memory:agency:s1", "agency"],
  ]);
  assert.deepEqual(
    routed(evaluateCheck(check, plain.items, { client: "Acme" }).breaches),
    [["memory:agency:s1", "Acme"]]
  );

  const [breach] = evaluateCheck(check, plain.items).breaches;

  assert.ok(breach);
  assert.equal(Object.hasOwn(breach, "client"), false);
});

test("clients.of answers for a campaign ref or a record, by the same rules", async () => {
  const outbound = createOutbound({
    adapter: adapter(),
    plugins: [clients({ rules: RULES })],
  });

  assert.equal(await outbound.clients.of("memory:agency:c1"), "Acme");
  assert.equal(await outbound.clients.of("memory:agency:c2"), "Globex");
  assert.equal(await outbound.clients.of("memory:agency:c3"), UNASSIGNED);

  const raw = createOutbound({ adapter: adapter() });
  const leads = await raw.leads.list();
  const senders = await raw.senders.list();
  const [lead] = leads.items;
  const [sender] = senders.items;

  assert.ok(lead && sender);
  assert.equal(await outbound.clients.of(lead), "Acme");
  assert.equal(await outbound.clients.of(sender), UNASSIGNED);
});

test("clients.of reads a campaign once, and not at all without a tag or name rule", async () => {
  let lookups = 0;
  const base = adapter();

  const counting = {
    ...base,
    getCampaign: (...args: Parameters<typeof base.getCampaign>) => {
      lookups += 1;

      return base.getCampaign(...args);
    },
  };

  const byTag = createOutbound({
    adapter: counting,
    plugins: [clients({ rules: RULES })],
  });

  await byTag.clients.of("memory:agency:c1");
  await byTag.clients.of("memory:agency:c1");
  assert.equal(lookups, 1);

  const byId = createOutbound({
    adapter: counting,
    plugins: [clients({ rules: [{ campaignIds: ["c1"], client: "Acme" }] })],
  });

  assert.equal(await byId.clients.of("memory:agency:c1"), "Acme");

  const byWorkspace = createOutbound({
    adapter: counting,
    plugins: [clients()],
  });

  assert.equal(await byWorkspace.clients.of("memory:agency:s1"), "agency");
  assert.equal(lookups, 1);
});

test("clients.of refuses a string that is not a ref, and passes on a failed lookup", async () => {
  const outbound = createOutbound({
    adapter: adapter(),
    plugins: [clients({ rules: RULES })],
  });

  await assert.rejects(outbound.clients.of("c1"), { code: "Invalid" });
  await assert.rejects(outbound.clients.of("memory:agency:nope"), {
    code: "NotFound",
  });
});

// Two leads in two campaigns, and a `campaigns.get` that fails for the first
// campaign as many times as asked.
const flaky = (failures: number) => {
  const base = memory({
    data: {
      ...data,
      leads: [
        ...data.leads,
        { campaignId: "c2", email: "q@x.example.com", id: "l2" },
      ],
    },
    workspaceId: "agency",
  });

  let left = failures;

  return {
    ...base,
    getCampaign: (...args: Parameters<typeof base.getCampaign>) => {
      if (args[0].endsWith("c1") && left > 0) {
        left -= 1;

        return Promise.reject(new Error("lookup down"));
      }

      return base.getCampaign(...args);
    },
  };
};

// Leads only, so the `campaigns.get` lookups fire nothing. It names a client
// of its own, which must not stand in for one that could not be looked up.
const everyLead: AlertRule = {
  check: (record) =>
    "email" in record
      ? {
          client: "Initech",
          message: "seen",
          rule: "seen",
          subject: record.ref,
          threshold: null,
          value: null,
        }
      : null,
  name: "seen",
};

const watched = (failures: number) => {
  const fired: Alert[] = [];

  const outbound = createOutbound({
    adapter: flaky(failures),
    plugins: [
      clients({ rules: RULES }),
      alerts({
        notify: (found) => {
          fired.push(...found);
        },
        rules: [everyLead],
      }),
    ],
  });

  return { fired, outbound };
};

test("an alert whose client lookup fails is sent without one, and the others keep theirs", async () => {
  const { fired, outbound } = watched(1);

  const page = await outbound.leads.list();
  await outbound.alerts.flush();

  assert.equal(page.items.length, 2);
  assert.deepEqual(routed(fired), [
    ["memory:agency:l1", undefined],
    ["memory:agency:l2", "Globex"],
  ]);
  assert.ok(fired[0]);
  assert.equal(Object.hasOwn(fired[0], "client"), false);
});

test("a lookup that keeps failing fails the read in clients(), and the alerts are still sent", async () => {
  const { fired, outbound } = watched(Number.POSITIVE_INFINITY);

  // `clients()` cannot tag the lead, so it fails the read, with or without alerts.
  await assert.rejects(outbound.leads.list());
  await outbound.alerts.flush();

  assert.deepEqual(routed(fired), [
    ["memory:agency:l1", undefined],
    ["memory:agency:l2", "Globex"],
  ]);
});
