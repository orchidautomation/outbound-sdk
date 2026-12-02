// mailGateways (OUT-254): recipient domains labelled by mail gateway from MX
// records, through a resolver the caller supplies. DNS and the clock are fakes.

import assert from "node:assert/strict";
import { test } from "node:test";

import { memoryCacheStore } from "../../src/cache/index.ts";
import { MAIL_GATEWAY_RULES, mailGateways } from "../../src/insights/index.ts";
import type { MxRecord, RecipientDomain } from "../../src/insights/index.ts";

const row = (domain: string, leads = 1, bounced = 0): RecipientDomain => ({
  bounced,
  domain,
  high: null,
  leads,
  low: null,
  rate: leads === 0 ? null : bounced / leads,
});

const report = (...domains: RecipientDomain[]) => ({ domains, tooFew: [] });

const mx = (exchange: string, priority = 10): MxRecord => ({
  exchange,
  priority,
});

/** A fake DNS: the records or the error of each domain, and what was asked. */
const dns = (zone: Record<string, MxRecord[] | Error>) => {
  const asked: string[] = [];

  return {
    asked,
    resolveMx: (domain: string): Promise<MxRecord[]> => {
      asked.push(domain);
      const answer = zone[domain] ?? new Error("queryMx ENOTFOUND");

      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    },
  };
};

// Real-world shapes of each vendor's MX hosts.
const HOSTS: readonly (readonly [string, string])[] = [
  ["us-smtp-inbound-1.mimecast.com", "Mimecast"],
  ["eu-smtp-inbound-1.mimecast-offshore.com", "Mimecast"],
  ["za-smtp-inbound-1.mimecast.co.za", "Mimecast"],
  ["mxa-00000000.gslb.pphosted.com", "Proofpoint"],
  ["mx1-us1.ppe-hosted.com", "Proofpoint"],
  ["acme-com.mail.protection.outlook.com", "Microsoft 365"],
  ["acme-com.a-v1.mx.microsoft", "Microsoft 365"],
  ["ASPMX.L.GOOGLE.COM.", "Google"],
  ["aspmx2.googlemail.com", "Google"],
  ["d1.ess.barracudanetworks.com", "Barracuda"],
  ["mx1.acme.iphmx.com", "Cisco IronPort"],
  ["acme.in.tmes.trendmicro.com", "Trend Micro"],
  ["cluster1.us.messagelabs.com", "Broadcom/Symantec"],
  ["mail.acme.example", "other"],
  // A look-alike is not the vendor.
  ["mx.notgoogle.com", "other"],
];

test("each built-in rule names its gateway, and an unmatched host is other with its hosts kept", async () => {
  const fake = dns(
    Object.fromEntries(
      HOSTS.map(([host], index) => [`d${index}.example`, [mx(host)]])
    )
  );

  const { domains } = await mailGateways(fake).classify(
    report(...HOSTS.map((_, index) => row(`d${index}.example`)))
  );

  assert.deepEqual(
    domains.map((each) => [each.mxHosts[0], each.gateway]),
    HOSTS.map((pair) => [...pair])
  );
});

test("the most preferred host names the gateway, and every host is kept", async () => {
  const fake = dns({
    "a.example": [
      mx("aspmx.l.google.com", 20),
      mx("us-smtp-inbound-1.mimecast.com", 5),
    ],
    "b.example": [mx("aspmx.l.google.com", 20), mx("mail.b.example", 5)],
  });

  const { domains } = await mailGateways(fake).classify(
    report(row("a.example"), row("b.example"))
  );

  assert.deepEqual(
    domains.map((each) => [each.gateway, each.mxHosts]),
    [
      ["Mimecast", ["us-smtp-inbound-1.mimecast.com", "aspmx.l.google.com"]],
      ["other", ["mail.b.example", "aspmx.l.google.com"]],
    ]
  );
});

test("a caller's rule added before the built-ins is used", async () => {
  const fake = dns({
    "a.example": [mx("in.mailguard.example")],
    "b.example": [mx("aspmx.l.google.com")],
  });

  const { domains } = await mailGateways({
    ...fake,
    rules: [
      { gateway: "MailGuard", suffixes: ["mailguard.example"] },
      ...MAIL_GATEWAY_RULES,
    ],
  }).classify(report(row("a.example"), row("b.example")));

  assert.deepEqual(
    domains.map((each) => each.gateway),
    ["MailGuard", "Google"]
  );
});

test("a resolver error is unknown with a note, never no_mx; an empty or null MX is no_mx", async () => {
  const fake = dns({
    "broken.example": new Error("queryMx SERVFAIL broken.example"),
    "empty.example": [],
    "null.example": [mx("", 0)],
  });

  const result = await mailGateways(fake).classify(
    report(row("broken.example"), row("empty.example"), row("null.example"))
  );

  assert.deepEqual(
    result.domains.map((each) => each.gateway),
    ["unknown", "no_mx", "no_mx"]
  );
  assert.match(result.domains[0]?.note ?? "", /SERVFAIL/u);
  assert.match(result.notes.join(" "), /1 domain could not be looked up/u);
});

test("a cached domain is not looked up again within the TTL, and a failure is not cached", async () => {
  const fake = dns({
    "a.example": [mx("aspmx.l.google.com")],
    "broken.example": new Error("timeout"),
  });

  let clock = 0;
  const store = memoryCacheStore();
  const options = { ...fake, now: () => clock, store };
  const asked = report(row("a.example"), row("broken.example"));

  await mailGateways(options).classify(asked);
  // 24 hours, less a millisecond; a second instance shares the store.
  clock = 86_399_999;
  const again = await mailGateways(options).classify(asked);

  assert.deepEqual(fake.asked, [
    "a.example",
    "broken.example",
    "broken.example",
  ]);
  assert.equal(again.domains[0]?.gateway, "Google");

  clock = 86_400_000;
  await mailGateways(options).classify(report(row("a.example")));
  assert.equal(fake.asked.filter((each) => each === "a.example").length, 2);
});

test("the default store serves a repeat run on the same instance", async () => {
  const fake = dns({ "a.example": [mx("aspmx.l.google.com")] });
  const gateways = mailGateways(fake);

  await gateways.classify(report(row("a.example")));
  await gateways.classify(report(row("a.example")));

  assert.deepEqual(fake.asked, ["a.example"]);
});

test("rolls leads, bounced, rate and interval up per gateway, worst first, small domains included", async () => {
  const fake = dns({
    "a.example": [mx("us-smtp-inbound-1.mimecast.com")],
    "b.example": [mx("eu-smtp-inbound-1.mimecast.com")],
    "c.example": [mx("aspmx.l.google.com")],
  });

  const { gateways } = await mailGateways(fake).classify({
    domains: [row("c.example", 100, 1), row("a.example", 90, 75)],
    tooFew: [row("b.example", 10, 5)],
  });

  // Wilson 95% intervals of 80/100 and 1/100, worked from the textbook formula.
  assert.deepEqual(gateways, [
    {
      bounced: 80,
      domains: 2,
      gateway: "Mimecast",
      high: 0.8666,
      leads: 100,
      low: 0.7112,
      rate: 0.8,
    },
    {
      bounced: 1,
      domains: 1,
      gateway: "Google",
      high: 0.0545,
      leads: 100,
      low: 0.0018,
      rate: 0.01,
    },
  ]);
});

test("a store that fails fails the run, rather than reading as a failed lookup", async () => {
  const store = {
    ...memoryCacheStore(),
    get: () => Promise.reject(new Error("store is down")),
  };

  await assert.rejects(
    mailGateways({ ...dns({}), store }).classify(report(row("a.example"))),
    /store is down/u
  );
});

test("a stored entry that is not a list of MX records is looked up again and overwritten", async () => {
  const corrupt = [
    "not json",
    "{}",
    "null",
    '[{"exchange":1,"priority":10}]',
    '[{"exchange":"mx.example"}]',
  ];

  for (const note of corrupt) {
    const inner = memoryCacheStore();
    const keys: string[] = [];
    const fake = dns({ "a.example": [mx("aspmx.l.google.com")] });

    const gateways = mailGateways({
      ...fake,
      store: {
        ...inner,
        set: (key, entry, ttlMs) => {
          keys.push(key);

          return inner.set(key, entry, ttlMs);
        },
      },
    });

    await gateways.classify(report(row("a.example")));
    const [key = ""] = keys;

    await inner.set(
      key,
      {
        output: { evidence: "exact", items: [], notes: [note] },
        storedAt: Date.now(),
      },
      1000
    );

    const again = await gateways.classify(report(row("a.example")));
    const third = await gateways.classify(report(row("a.example")));

    assert.deepEqual(again.domains[0]?.mxHosts, ["aspmx.l.google.com"], note);
    assert.equal(third.domains[0]?.gateway, "Google", note);
    // The first run and the one that found the bad entry; the third was served.
    assert.equal(fake.asked.length, 2, note);
  }
});

test("gateways with enough leads rank by interval low, ahead of smaller ones", async () => {
  const fake = dns({
    "one.example": [mx("aspmx.l.google.com")],
    "some.example": [mx("us-smtp-inbound-1.mimecast.com")],
  });

  const input = [row("one.example", 1, 1), row("some.example", 200, 40)];

  const order = async (minLeads?: number) => {
    const { gateways } = await mailGateways(fake).classify({
      domains: input,
      minLeads,
      tooFew: [],
    });

    return gateways.map((each) => each.gateway);
  };

  // 20 leads is the insight's default.
  assert.deepEqual(await order(), ["Mimecast", "Google"]);
  // With both large enough, `low` decides: 0.2065 for 1 of 1, 0.1505 for 40 of 200.
  assert.deepEqual(await order(1), ["Google", "Mimecast"]);
});

test("among large gateways the higher low wins over the higher rate, and no rate is last", async () => {
  const fake = dns({
    "few.example": [mx("aspmx.l.google.com")],
    "many.example": [mx("us-smtp-inbound-1.mimecast.com")],
    "none.example": [mx("mx1.acme.iphmx.com")],
    "small.example": [mx("mail.small.example")],
  });

  const { gateways } = await mailGateways(fake).classify({
    domains: [
      row("none.example", 0, 0),
      row("small.example", 19, 19),
      // 0.6 with low 0.3866, against 0.55 with low 0.4808.
      row("few.example", 20, 12),
      row("many.example", 200, 110),
    ],
    tooFew: [],
  });

  assert.deepEqual(
    gateways.map((each) => each.gateway),
    ["Mimecast", "Google", "other", "Cisco IronPort"]
  );
});
