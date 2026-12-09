// The offline workspace's daily numbers. The vendor fixtures under fixtures/
// each hold one canned analytics example, whatever campaign, mailbox or dates
// are asked for, so offline day rows covered one to three days and never added
// up. This overlay answers the stats day endpoints with one coherent workspace
// instead: a row for every day of the requested window, each campaign's days
// generated from its id, the workspace the sum of its campaigns, and the
// mailboxes an exact split of the workspace. Everything else still comes from
// the fixtures.

import { fixture } from "../packages/outbound-sdk/test/helpers/fixtures.ts";
import { json } from "../packages/outbound-sdk/test/helpers/http.ts";
import type {
  Handler,
  RecordedRequest,
} from "../packages/outbound-sdk/test/helpers/http.ts";

type Counts = Readonly<Record<string, number>>;

const DAY = 86_400_000;

/** A window with neither end is the 14 days before today, as case 28 reads it. */
const DEFAULT_DAYS = 14;

const sum = (parts: readonly Counts[]): Counts => {
  const total: Record<string, number> = {};

  for (const part of parts) {
    for (const [key, value] of Object.entries(part)) {
      total[key] = (total[key] ?? 0) + value;
    }
  }

  return total;
};

const hash = (text: string): number => {
  let value = 7;

  for (const char of text) {
    value = (value * 31 + (char.codePointAt(0) ?? 0)) % 2_147_483_647;
  }

  return value;
};

/** `count` in 0 to `span - 1`, the same for one (key, date, field) every run. */
const pick = (key: string, date: string, field: string, span: number) =>
  hash(`${key}|${date}|${field}`) % span;

/** The UTC days from `from` to `to`, both ends counted. */
export const daysBetween = (from: string, to: string): string[] => {
  const days: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);

  for (let at = Date.parse(`${from}T00:00:00Z`); at <= end; at += DAY) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }

  return days;
};

const lastDays = (): { from: string; to: string } => {
  const today = Math.floor(Date.now() / DAY) * DAY;

  return {
    from: new Date(today - DEFAULT_DAYS * DAY).toISOString().slice(0, 10),
    to: new Date(today - DAY).toISOString().slice(0, 10),
  };
};

const window = (
  from: string | null | undefined,
  to: string | null | undefined
): string[] => {
  const fallback = lastDays();

  return daysBetween(
    from?.slice(0, 10) ?? fallback.from,
    to?.slice(0, 10) ?? fallback.to
  );
};

/** `part` of `parts` equal shares of `total`: the shares add back to `total`. */
const share = (total: number, parts: number, part: number): number =>
  Math.floor(total / parts) + (part < total % parts ? 1 : 0);

const ids = (provider: string, files: readonly string[]): string[] =>
  files.flatMap((file) => {
    const page = fixture(provider, file) as {
      items: { id: string | number }[];
    };

    return page.items.map((item) => String(item.id));
  });

const INSTANTLY_CAMPAIGNS = ids("instantly", [
  "listCampaigns.json",
  "listCampaigns.page2.json",
]);

const INSTANTLY_MAILBOXES = [
  "listAccounts.json",
  "listAccounts.page2.json",
].flatMap((file) => {
  const page = fixture("instantly", file) as { items: { email: string }[] };

  return page.items.map((item) => item.email);
});

const HEYREACH_CAMPAIGNS = ids("heyreach", [
  "listCampaigns.json",
  "listCampaigns.page2.json",
]);

/** One Instantly campaign's day, in the vendor's field names. */
const instantlyDay = (campaign: string, date: string): Counts => {
  const sent = 40 + pick(campaign, date, "sent", 60);
  const replies = pick(campaign, date, "replies", 6);
  const clicks = pick(campaign, date, "clicks", 5);
  const opportunities = pick(campaign, date, "opps", 2);

  return {
    clicks,
    contacted: sent - pick(campaign, date, "repeat", 10),
    new_leads_contacted: Math.floor(sent / 3),
    opened: replies * 4 + pick(campaign, date, "opened", 9),
    opportunities,
    replies,
    replies_automatic: Math.min(replies, pick(campaign, date, "auto", 2)),
    sent,
    unique_clicks: Math.min(clicks, pick(campaign, date, "unique-clicks", 3)),
    unique_opened: replies * 3,
    unique_opportunities: opportunities,
    unique_replies: replies,
    unique_replies_automatic: Math.min(
      replies,
      pick(campaign, date, "auto", 2)
    ),
  };
};

/** One HeyReach campaign's day, in the vendor's field names. */
const heyreachDay = (campaign: string, date: string): Counts => {
  const started = 20 + pick(campaign, date, "started", 40);
  const connections = 60 + pick(campaign, date, "connections", 50);

  return {
    connectionsAccepted: Math.floor(connections / 7),
    connectionsSent: connections,
    follows: 0,
    inmailMessagesSent: 0,
    messagesSent: started + pick(campaign, date, "follow-ups", 30),
    postLikes: 0,
    profileViews: 0,
    totalInmailReplies: 0,
    totalInmailStarted: 0,
    totalMessageReplies: pick(
      campaign,
      date,
      "replies",
      Math.floor(started / 3)
    ),
    totalMessageStarted: started,
  };
};

const rate = (part: number, whole: number): number =>
  whole === 0 ? 0 : part / whole;

const heyreachStats = (counts: Counts): Counts => ({
  ...counts,
  connectionAcceptanceRate: rate(
    counts.connectionsAccepted ?? 0,
    counts.connectionsSent ?? 0
  ),
  inMailReplyRate: 0,
  messageReplyRate: rate(
    counts.totalMessageReplies ?? 0,
    counts.totalMessageStarted ?? 0
  ),
});

const query = (url: URL, name: string): string | null =>
  url.searchParams.get(name);

/** Instantly's daily analytics: one campaign, or the workspace's campaigns added. */
const instantlyCampaignDays = (url: URL): unknown[] => {
  const campaign = query(url, "campaign_id");
  const ofCampaigns = campaign === null ? INSTANTLY_CAMPAIGNS : [campaign];

  return window(query(url, "start_date"), query(url, "end_date")).map(
    (date) => ({
      ...sum(ofCampaigns.map((id) => instantlyDay(id, date))),
      date,
    })
  );
};

const mailboxes = (url: URL): string[] => {
  const named = url.searchParams
    .getAll("emails")
    .flatMap((value) => value.split(","))
    .filter((email) => email !== "");

  // A mailbox the workspace does not have reports no days.
  return named.length === 0
    ? INSTANTLY_MAILBOXES
    : named.filter((email) => INSTANTLY_MAILBOXES.includes(email));
};

/** Instantly's mailbox days: every day for each mailbox, an exact share of the workspace. */
const instantlyMailboxDays = (url: URL): unknown[] =>
  window(query(url, "start_date"), query(url, "end_date")).flatMap((date) => {
    const whole = sum(INSTANTLY_CAMPAIGNS.map((id) => instantlyDay(id, date)));

    return mailboxes(url).map((email) => {
      const part = INSTANTLY_MAILBOXES.indexOf(email);

      return {
        ...Object.fromEntries(
          Object.entries(whole).map(([key, value]) => [
            key,
            share(value, INSTANTLY_MAILBOXES.length, part),
          ])
        ),
        bounced: 0,
        date,
        email_account: email,
      };
    });
  });

interface HeyreachBody {
  readonly campaignIds?: readonly number[];
  readonly startDate?: string;
  readonly endDate?: string;
}

const heyreachCampaigns = (body: HeyreachBody): string[] =>
  body.campaignIds === undefined || body.campaignIds.length === 0
    ? HEYREACH_CAMPAIGNS
    : body.campaignIds.map(String);

const stamp = (date: string): string => `${date}T00:00:00Z`;

/** HeyReach's `GetOverallStats`: the chosen campaigns added, by day and overall. */
const heyreachOverall = (body: HeyreachBody): unknown => {
  const days = window(body.startDate, body.endDate);
  const chosen = heyreachCampaigns(body);

  const perDay = days.map((date) => ({
    date,
    stats: sum(chosen.map((id) => heyreachDay(id, date))),
  }));

  return {
    byDayStats: Object.fromEntries(
      perDay.map((day) => [stamp(day.date), heyreachStats(day.stats)])
    ),
    overallStats: heyreachStats(sum(perDay.map((day) => day.stats))),
  };
};

const named = (id: string, counts: Counts) => ({
  campaignId: Number(id),
  campaignName: `Example campaign ${id}`,
  isCampaignDeleted: false,
  ...heyreachStats(counts),
});

/** HeyReach's `GetOverallStatsByCampaign`: the same days, a row for each campaign. */
const heyreachByCampaign = (body: HeyreachBody): unknown => {
  const days = window(body.startDate, body.endDate);

  return {
    byDayStats: Object.fromEntries(
      days.map((date) => [
        stamp(date),
        heyreachCampaigns(body).map((id) => named(id, heyreachDay(id, date))),
      ])
    ),
    overallStats: heyreachCampaigns(body).map((id) =>
      named(id, sum(days.map((date) => heyreachDay(id, date))))
    ),
  };
};

const INSTANTLY = "https://api.instantly.ai";
const HEYREACH = "https://api.heyreach.io";

const body = (request: RecordedRequest): HeyreachBody =>
  request.body === undefined ? {} : (JSON.parse(request.body) as HeyreachBody);

/** `inner` with the stats day endpoints answered from the one offline workspace. */
export const workspaceHandler =
  (inner: Handler): Handler =>
  (request, index) => {
    const url = new URL(request.url);

    if (url.origin === INSTANTLY && request.method === "GET") {
      if (url.pathname === "/api/v2/campaigns/analytics/daily") {
        return json(instantlyCampaignDays(url));
      }

      if (url.pathname === "/api/v2/accounts/analytics/daily") {
        return json(instantlyMailboxDays(url));
      }
    }

    if (url.origin === HEYREACH && request.method === "POST") {
      if (url.pathname === "/api/public/stats/GetOverallStats") {
        return json(heyreachOverall(body(request)));
      }

      if (url.pathname === "/api/public/stats/GetOverallStatsByCampaign") {
        return json(heyreachByCampaign(body(request)));
      }
    }

    return inner(request, index);
  };
