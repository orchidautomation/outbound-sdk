import { createOutbound } from "outbound-sdk";
import { instantly } from "outbound-sdk/instantly";

// Stands in for Instantly: three invented pages of an audit log, served by
// starting_after. No request leaves the machine.
interface Page {
  items: { id: string }[];
  next?: string;
}

const pages = new Map<string, Page>([
  ["", { items: [{ id: "log-1" }, { id: "log-2" }], next: "p2" }],
  ["p2", { items: [{ id: "log-3" }, { id: "log-4" }], next: "p3" }],
  ["p3", { items: [{ id: "log-5" }] }],
]);

const outbound = createOutbound({
  adapter: instantly({ apiKey: "placeholder-key" }),
  fetch: (input) => {
    const after = new URL(String(input)).searchParams.get("starting_after");
    const page = pages.get(after ?? "");

    return Promise.resolve(
      Response.json({ items: page?.items, next_starting_after: page?.next })
    );
  },
});

// Every page, as one list of the vendor's own records.
const every = await outbound.native.readAll("auditLogs").toArray();

console.log("every page:", every.length, "records");

// Stop after two pages. The walk says it stopped and where to go on.
const walk = outbound.native.readAll("auditLogs", {}, { pages: 2 });
const first = await walk.toArray();

console.log("two pages:", first.length, "records, truncated:", walk.truncated);

// Resume from the cursor: the rest, and no record twice.
const rest = await outbound.native
  .readAll("auditLogs", {}, { cursor: walk.cursor })
  .toArray();

console.log("the rest:", JSON.stringify(rest));

// A read that does not page by cursor is refused before any request.
try {
  outbound.native.readAll("launchedCampaignCount");
} catch (error) {
  console.log(String(error));
}
