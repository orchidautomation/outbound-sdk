---
name: outbound-sdk-capacity
description: Plan outbound volume through outbound-sdk. Covers when each campaign runs out of leads, what the leads left should produce in replies and positive replies (with a range), whether the senders can carry what the campaigns ask for, which mailboxes are ready to take more, and how many leads or mailboxes to add to hit a target. Use when the user asks "when do we run out of leads", "which campaigns run out this week", "how many leads do I need to load", "do I need more inboxes", "can we double volume", "how many replies will this list get", "pipeline forecast", for Instantly, Smartlead, HeyReach or EmailBison.
allowed-tools: Bash(npx outbound-sdk *), Bash(outbound *)
---

# Lead runway and sending capacity

Two questions decide next week's volume: are there people left to send to, and are there mailboxes to send from. This skill answers both from the vendor's counts, then does the planning arithmetic in the open. Each call below is an MCP tool with the same name and input. From a shell, run the same tools with `npx outbound-sdk tool`. Follow the reading rules in the `outbound-sdk-answering` skill.

## 1. Which campaigns run out, all at once

```sh
export OUTBOUND_SDK_PROVIDER=memory   # demo data; leave this out to read the user's own vendors
npx outbound-sdk tool client_report --input '{"runway_days":7}'
```

`client_report` lists every active campaign that runs out within `runway_days` in `runningOutOfLeads`, soonest first. Each entry has a `state`, `remaining`, `dailyContactRate` and `daysLeft`:

- `draining`: the leads left run out within `runway_days`
- `out_of_leads`: no lead is left to start

Campaigns with leads left but none started in the period are listed in `stalled`. This is one call for the whole workspace, so do not loop `lead_runway` over every campaign to find them.

## 2. One campaign in depth

```sh
export OUTBOUND_SDK_PROVIDER=memory
npx outbound-sdk tool lead_runway --input '{"campaign":"cmp_founders"}'
npx outbound-sdk tool lead_runway --input '{"campaign":"cmp_founders","view":"forecast"}'
```

- **View `runway`** gives `runwayDays`, the days until no new lead is left to start, from the leads not yet started and `contactedPerDay`, the recent pace of new leads started. It is based on leads started, never emails sent. `lookback_days` sets the pace window. Read its `next`: a `null` `runwayDays` means there is no pace to divide by, and a `null` `notStarted` means the vendor does not say which leads have started, so every active lead was counted as not started.
- **View `forecast`** gives the same runway, plus leads by status and the replies and positive replies to expect from the leads left, each with a 95% range.

Both are estimates (`estimate: true`), and the forecast lists its `assumptions`. Quote them. Give the range, not the point: "expect 4 to 9 replies from the 120 leads left", and add that leads partway through the sequence may reply less.

## 3. Can the senders carry it?

```sh
export OUTBOUND_SDK_PROVIDER=memory
npx outbound-sdk tool sender_capacity
npx outbound-sdk tool sender_capacity --input '{"view":"load"}'
npx outbound-sdk tool sender_health --input '{"checks":["warmup"]}'
```

- **View `capacity`** compares the daily capacity of active senders with the daily ask of active campaigns (`askRatio`), and the recent sends with capacity (`utilization`). `shortCampaigns` are campaigns whose own senders cannot cover their limit. `uncheckedCampaigns` and `withoutLimit` count what could not be judged. A campaign with no daily limit is not counted in the ask, so the ask is a floor.
- **View `load`** finds senders on too many campaigns, active senders on none (spare capacity), and campaigns on one sender.
- **`sender_health` check `warmup`** lists mailboxes not ready to take volume, and why. Only ready mailboxes count as room to grow.

## 4. The planning arithmetic

The tools give the inputs. The plan is your arithmetic, so show it and label it as an estimate:

- **Leads to load** to keep a campaign sending for N more days: the pace × N − the leads left (`dailyContactRate` and `remaining` in `client_report`, or `contactedPerDay` and `notStarted` in `lead_runway`, with `activeLeads` when `notStarted` is `null`).
- **Mailboxes to add** for a new daily target: `(target − capacity.daily) ÷ per-mailbox limit`. Take the per-mailbox limit from the user's current senders (`sender_health` check `status` lists each `dailyLimit`). New mailboxes then need warmup before they count.
- **Replies from a new list**: the forecast's rate applies only to the same audience and copy. For a different list, say the estimate does not carry over.

Example: "Q4 SaaS founders starts 30 new leads a day and has 1 left, so it runs out today. 30 × 14 − 1 = 419 more leads keep it sending for two weeks. That is my arithmetic from the vendor's counts."

## The answer

1. Out of leads now, then running out this week, soonest first, with the leads to load for each.
2. Capacity: ask against capacity, utilization, and campaigns their senders cannot cover.
3. Room to grow: ready mailboxes with spare limit, idle senders, and how many more are needed for the user's target.
4. What could not be judged: campaigns without a limit, unchecked campaigns, `null` counts and `meta.notes`.

Loading leads, adding mailboxes and changing limits are the user's changes, in their vendor.

## Never

- Present a forecast as a promise, or drop its range.
- Count a mailbox that is not warmed up as capacity.
- Base runway on emails sent; it is based on new leads started.
