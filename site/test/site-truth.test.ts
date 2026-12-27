// Holds what the site says about the project to the code, so a page cannot
// keep claiming something after it stops being true.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { clients } from "../../packages/outbound-sdk/src/clients/index.ts";
import { createOutbound } from "../../packages/outbound-sdk/src/index.ts";
import {
  insightTools,
  listInsights,
} from "../../packages/outbound-sdk/src/insights/index.ts";
import {
  memory,
  demoData,
} from "../../packages/outbound-sdk/src/memory/index.ts";
import { providers } from "../../packages/outbound-sdk/src/providers/index.ts";
import { createTools } from "../../packages/outbound-sdk/src/tools/index.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CONTENT = path.join(ROOT, "site/content");

const read = (file: string): string =>
  readFileSync(path.join(ROOT, file), "utf-8");

const manifest = JSON.parse(read("packages/outbound-sdk/package.json")) as {
  version: string;
  exports: Record<string, unknown>;
};

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(path.join(dir, entry.name))
      : [path.join(dir, entry.name)]
  );

const pages = walk(CONTENT).filter((file) => /\.mdx?$/u.test(file));

const INSIGHT_COUNT_FILES = [
  "README.md",
  "packages/outbound-sdk/README.md",
  "site/content/docs/index.mdx",
  "site/content/docs/insights/index.mdx",
  "site/content/docs/cli/commands.mdx",
  "site/content/_examples/agent-tools/outbound.ts",
  "skills/outbound-sdk-answering/SKILL.md",
  "examples/eve-outbound-desk/README.md",
];

// Whether `npm install outbound-sdk` fails. 0.1.0 was published to npm on
// 2026-11-15, so the "no install command" rule below no longer applies. Kept
// in step with the same constant in skills/test/skills.test.ts.
const unpublished = false;

test("the status page and the status notice give each adapter its maturity", () => {
  const status = read("site/content/docs/status.mdx");
  const notice = read("site/content/_snippets/status.mdx");

  for (const provider of providers.filter(({ id }) => id !== "memory")) {
    assert.match(
      status,
      new RegExp(`\\| ${provider.name} \\| \`${provider.maturity}\` \\|`, "u"),
      `docs/status.mdx lists ${provider.name} as ${provider.maturity}`
    );
    assert.match(
      read("site/blume.config.ts"),
      new RegExp(`${provider.name}[^."]*${provider.maturity}`, "u"),
      `blume.config.ts calls ${provider.name} ${provider.maturity}`
    );
    assert.match(
      notice.replaceAll(/\s+/gu, " "),
      new RegExp(`${provider.name}[^.]*\`${provider.maturity}\``, "u"),
      `_snippets/status.mdx calls ${provider.name} ${provider.maturity}`
    );
  }
});

test("while the package is unpublished, no page shows an install command for it", () => {
  if (!unpublished) {
    return;
  }

  // The installation page says the command does not work, in a callout.
  const allowed = path.join(CONTENT, "docs/installation.mdx");

  const install =
    /(?:npm (?:i|install|add)|pnpm add|yarn add|bun add|npx(?: -y)?) +(?:-\S+ +)*outbound-sdk(?![\w/-]*\.tgz)/u;

  for (const page of pages) {
    for (const line of readFileSync(page, "utf-8").split("\n")) {
      if (install.test(line)) {
        assert.ok(
          page === allowed ||
            /does not|not work|not published|unpublished|once it is published|after the first release/iu.test(
              line
            ),
          `${path.relative(ROOT, page)} shows an install command without saying it does not work: ${line.trim()}`
        );
      }
    }
  }

  assert.match(
    read("site/content/docs/installation.mdx"),
    /not been published/u
  );
  assert.match(read("site/content/_snippets/status.mdx"), /not on npm/u);
  assert.match(read("site/blume.config.ts"), /not on npm yet/u);
});

// Wording that says the package cannot be installed from npm.
const claimsUnpublished =
  /not on npm|npm yet|not (?:yet )?(?:been )?published|unpublished/iu;

test("once the package is published, nothing on the site says it is not on npm", () => {
  assert.ok(claimsUnpublished.test("Preview · not on npm yet"));
  assert.ok(claimsUnpublished.test("It has not been published yet."));
  assert.ok(!claimsUnpublished.test("Preview · on npm as 0.x"));
  assert.ok(!claimsUnpublished.test("To run an unreleased commit, build it."));

  if (unpublished) {
    return;
  }

  // The custom pages (the home page) and the banner are not under content/.
  const surfaces = [
    ...pages,
    ...walk(path.join(ROOT, "site/pages")).filter((file) =>
      file.endsWith(".astro")
    ),
    path.join(ROOT, "site/blume.config.ts"),
  ];

  for (const file of surfaces) {
    for (const line of readFileSync(file, "utf-8").split("\n")) {
      assert.ok(
        !claimsUnpublished.test(line),
        `${path.relative(ROOT, file)} says the package is not on npm: ${line.trim()}`
      );
    }
  }
});

test("every public subpath has a page", () => {
  const home: Readonly<Record<string, string>> = {
    ".": "docs/usage.mdx",
    "./cards": "docs/cards.mdx",
    "./cli": "docs/cli/index.mdx",
    "./combine": "docs/adapters/combine.mdx",
    "./emailbison": "docs/adapters/emailbison.mdx",
    "./heyreach": "docs/adapters/heyreach.mdx",
    "./insights": "docs/insights/index.mdx",
    "./instantly": "docs/adapters/instantly.mdx",
    "./loader": "docs/adapters/index.mdx",
    "./memory": "docs/adapters/memory.mdx",
    "./providers": "docs/adapters/index.mdx",
    "./redis": "docs/rate-limits.mdx",
    "./smartlead": "docs/adapters/smartlead.mdx",
    "./text": "docs/api/records.mdx",
    "./tools": "docs/tools/index.mdx",
    "./tools/ai-sdk": "docs/tools/ai-sdk.mdx",
    "./tools/claude-agent": "docs/tools/claude-agent.mdx",
    "./webhooks": "docs/webhooks/index.mdx",
  };

  for (const subpath of Object.keys(manifest.exports)) {
    const page = home[subpath] ?? `docs/plugins/${subpath.slice(2)}.mdx`;
    const file = path.join(CONTENT, page);

    assert.ok(existsSync(file), `${subpath} is documented at ${page}`);
    assert.ok(
      subpath === "." ||
        readFileSync(file, "utf-8").includes(
          `outbound-sdk/${subpath.slice(2)}`
        ),
      `${page} names outbound-sdk/${subpath.slice(2)}`
    );
  }
});

test("current insight counts in docs and examples match listInsights", () => {
  const count = listInsights().length;
  const claim = /\b(?<count>\d+)\s+(?:computed\s+)?(?:insights|answers)\b/giu;

  for (const file of INSIGHT_COUNT_FILES) {
    const text = read(file);
    const matches = [...text.matchAll(claim)];

    assert.ok(matches.length > 0, `${file} has a current insight count`);

    for (const match of matches) {
      assert.equal(
        Number(match.groups?.count),
        count,
        `${file} says ${match[0]}, but listInsights() returns ${count}`
      );
    }
  }
});

test("MCP tool counts match the current recorded memory server list", () => {
  const sample = read("site/content/_examples/cli-mcp/server.out.txt");

  const count = Number(
    /tools\/list: (?<count>\d+) tools/u.exec(sample)?.groups?.count
  );

  const guide = read("site/content/docs/guides/mcp-server.mdx");
  const setup = read("skills/outbound-sdk-setup/SKILL.md");

  assert.ok(Number.isInteger(count), "the MCP example records tools/list");
  assert.match(guide, new RegExp(`\\*\\*${count} tools\\*\\*`, "u"));
  assert.match(setup, new RegExp(`current[^\\n.]*\\b${count} tools\\b`, "iu"));

  for (const [file, text] of [
    ["site/content/docs/guides/mcp-server.mdx", guide],
    ["skills/outbound-sdk-setup/SKILL.md", setup],
  ] as const) {
    const historical = text
      .split("\n")
      .filter((line) => /35 tools/u.test(line));

    assert.ok(historical.length > 0, `${file} retains the dated observation`);
    assert.ok(
      historical.every((line) => /historical/iu.test(line)),
      `${file} labels every 35-tool observation as historical`
    );
  }
});

test("the run-many-clients guide explains the rollup default and opt-in", () => {
  const guide = read("site/content/docs/guides/run-many-clients.mdx");

  assert.match(
    guide,
    /By default, one failing member fails a combined rollup/u
  );
  assert.match(
    guide,
    /Pass `partial: true` to `clients\.stats\(\)` or `compare_clients`/u
  );
  assert.match(guide, /lists failures and sets `meta\.complete` to `false`/u);
});

test("the clients docs say campaignIds matches a campaign by ref or bare vendor id, as the plugin does", async () => {
  const page = read("site/content/docs/plugins/clients.mdx");
  const guide = read("site/content/docs/guides/run-many-clients.mdx");

  assert.match(
    page,
    /\| `campaignIds` \| `string\[\]` \| Records of a campaign whose `ref` or bare vendor id is in the list\. \|/u
  );
  assert.doesNotMatch(page, /Use refs, not bare vendor ids/u);
  assert.match(guide, /`campaignIds` \(refs or bare vendor ids\)/u);

  for (const campaignId of ["c1", "memory:agency:c1"]) {
    const outbound = createOutbound({
      adapter: memory({
        data: {
          campaigns: [{ id: "c1", name: "One", status: "active", tags: [] }],
        },
        workspaceId: "agency",
      }),
      plugins: [
        clients({ rules: [{ campaignIds: [campaignId], client: "Acme" }] }),
      ],
    });

    const [campaign] = (await outbound.campaigns.list()).items;
    assert.equal(
      campaign !== undefined && "client" in campaign ? campaign.client : null,
      "Acme",
      `${campaignId} matches the campaign`
    );
  }
});

test("Eve guidance matches the actual memory tool result fields", async () => {
  const outbound = createOutbound({ adapter: memory({ data: demoData() }) });

  const tools = new Map(
    createTools(outbound, { extra: insightTools(outbound) }).map((tool) => [
      tool.name,
      tool,
    ])
  );

  const clientReportTool = tools.get("client_report");
  const campaignOverviewTool = tools.get("campaign_overview");
  const replySamplesTool = tools.get("reply_samples");

  assert.ok(clientReportTool);
  assert.ok(campaignOverviewTool);
  assert.ok(replySamplesTool);

  const clientReport = await clientReportTool.call({
    days: 7,
    max_campaigns: 1,
  });

  const campaignOverview = await campaignOverviewTool.call({});

  const replySamples = await replySamplesTool.call({
    include_bodies: true,
    limit: 1,
  });

  assert.ok(clientReport.ok);
  const reportData = clientReport.data;

  assert.ok(
    reportData !== null &&
      typeof reportData === "object" &&
      !Array.isArray(reportData)
  );
  assert.equal(Object.hasOwn(reportData, "complete"), false);
  assert.equal(Object.hasOwn(reportData, "notes"), false);
  assert.equal(Object.hasOwn(clientReport.meta, "complete"), true);
  assert.equal(Object.hasOwn(clientReport.meta, "notes"), true);
  assert.match(JSON.stringify(campaignOverview), /replyRateBasis/u);
  assert.doesNotMatch(JSON.stringify(campaignOverview), /reply_rate_basis/u);
  assert.match(JSON.stringify(replySamples), /untrustedContent/u);
  assert.doesNotMatch(JSON.stringify(replySamples), /untrusted_content/u);

  const instructions = read("examples/eve-outbound-desk/agent/instructions.md");

  const weekly = read(
    "examples/eve-outbound-desk/agent/skills/weekly-client-report/SKILL.md"
  );

  assert.match(instructions, /`meta\.complete`/u);
  assert.match(instructions, /`meta\.notes`/u);
  assert.match(instructions, /`replyRateBasis`/u);
  assert.match(instructions, /`untrustedContent`/u);
  assert.doesNotMatch(
    instructions,
    /data\.(?:complete|notes)|reply_rate_basis|untrusted_content/u
  );
  assert.match(weekly, /`meta\.complete`/u);
  assert.match(weekly, /`meta\.notes`/u);
  assert.doesNotMatch(weekly, /(?<!meta\.)`(?:complete|notes)`/u);
});

test("MCP and untrusted-content docs match the current output contract", () => {
  const mcp = read("site/content/docs/cli/mcp.mdx");
  const guide = read("site/content/docs/guides/mcp-server.mdx");
  const untrusted = read("site/content/docs/tools/untrusted-content.mdx");

  assert.match(mcp, /two `content` text blocks/u);
  assert.match(mcp, /capped at 25,000 characters/u);
  assert.match(mcp, /Pages default to 25 items, max 50/u);
  assert.doesNotMatch(
    mcp,
    /whole result as JSON text to a client on a protocol older/u
  );
  assert.match(
    guide,
    /progress notifications and accepts cancellation notifications/u
  );
  assert.match(untrusted, /`untrustedContent`/u);
  assert.match(untrusted, /outgoing text says it was written by your team/u);
  assert.doesNotMatch(untrusted, /`untrusted_content`/u);
});
