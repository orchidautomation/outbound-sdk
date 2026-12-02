// The tool set `outbound mcp` lists, made from the built-in tools and the
// insights: neighbours merged into one tool picked by `view` or `checks`,
// and a `scope` input on every tool (OUT-168). The tools keep their own
// names inside, so every hint is rewritten to name tools as they are listed.

import { z } from "zod";

import { OutboundError } from "../internal/errors.ts";
import { isJsonObject, isString, jsonInput } from "../internal/json.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import type { OutboundTool, ToolResult } from "../tools/index.ts";
import type { ToolCallOptions } from "../tools/registry.ts";
import { DEFAULT_TOOL_REQUESTS, failure } from "../tools/shared.ts";
import { unansweredReplies } from "./replies-thread.ts";
import { combined, requestsOf, sharedCapStop } from "./surface-checks.ts";
import { GROUPS, RENAMED } from "./surface-groups.ts";
import type { Group } from "./surface-groups.ts";
import {
  mergedProperties,
  propertiesOf,
  requiredOf,
  selectorSchema,
} from "./surface-schema.ts";
import {
  scopeField,
  scoped,
  takesCampaigns,
  unscoped,
} from "./surface-scope.ts";
import type { Scoping } from "./surface-scope.ts";

export type { Scoping } from "./surface-scope.ts";

export interface Surface {
  readonly tools: readonly OutboundTool[];
  /** Tools left out here whose view a listed tool still answers, masked. */
  readonly covered: ReadonlySet<string>;
  /** Each built-in tool or insight answered only inside a listed tool, with how it is called there. */
  readonly merged: ReadonlyMap<string, string>;
}

/** How a tool's own name is called as listed, such as `campaigns with view "ranking"`. */
const callsFor = (): Map<string, string> => {
  const calls = new Map<string, string>(Object.entries(RENAMED));

  for (const group of GROUPS) {
    for (const member of group.members) {
      if (member.tool !== group.name) {
        calls.set(
          member.tool,
          group.by === "view"
            ? `${group.name} with view "${member.key}"`
            : `${group.name} with checks ["${member.key}"]`
        );
      }
    }
  }

  return calls;
};

const CALLS = callsFor();

const OLD_NAME = new RegExp(`\\b(?:${[...CALLS.keys()].join("|")})\\b`, "gu");

/** The text with every tool's own name replaced by how it is called as listed. */
export const withNewNames = (text: string): string =>
  text.replaceAll(OLD_NAME, (name) => CALLS.get(name) ?? name);

const REDACTED_NEXT = new Map<string, string>([
  [
    "Use thread_context with a lead ref to read the conversation before calling. Use person_summary with a lead ref, email address or LinkedIn profile to see the person's other campaigns.",
    "Use thread_context with a lead ref to read the conversation before calling. Under redact, person with view summary takes a lead ref.",
  ],
  [
    "Use account_summary with their email domain to see everyone at the same company.",
    "Under redact, only person lookups by lead ref are available.",
  ],
  [
    "Use person_summary with one of the identifiers or lead refs to see what that person was sent and whether they replied.",
    "Use person_summary with a lead ref to see what that person was sent and whether they replied.",
  ],
  [
    "Use person_summary with a violating lead's ref or email address to see what they were already sent.",
    "Use person_summary with a violating lead's ref to see what they were already sent.",
  ],
  [
    "Use person_summary with one person's email address or lead ref for their full history, message by message.",
    "Use person_summary with a lead ref for their full history, message by message.",
  ],
]);

const REDACTED_PERSON_INPUTS = new Set([
  "domain",
  "email",
  "linkedin_url",
  "person",
]);

const redactedNext = (value: string): string => {
  let result = value;

  for (const [source, replacement] of REDACTED_NEXT) {
    result = result.replaceAll(source, replacement);
  }

  return result;
};

// Every `next` in an answer, findings' included, names tools as listed.
const renamedNext = (value: Json, redact: boolean): Json => {
  if (Array.isArray(value)) {
    return value.map((item) => renamedNext(item, redact));
  }

  if (!isJsonObject(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "next" && isString(item)
        ? withNewNames(redact ? redactedNext(item) : item)
        : renamedNext(item, redact),
    ])
  );
};

// Every hint names tools as listed, and so does a listed tool's own refusal.
const listedNames = (result: ToolResult, redact = false): ToolResult => {
  if (result.ok) {
    return {
      ...result,
      data: renamedNext(result.data, redact),
      next: withNewNames(redact ? redactedNext(result.next) : result.next),
    };
  }

  return {
    ...result,
    error: { ...result.error, message: withNewNames(result.error.message) },
    next: withNewNames(redact ? redactedNext(result.next) : result.next),
  };
};

/** The notes of an answer, with more in front. */
export const noted = (
  result: ToolResult,
  notes: readonly string[]
): ToolResult => {
  if (notes.length === 0) {
    return result;
  }

  return result.ok
    ? {
        ...result,
        meta: { ...result.meta, notes: [...notes, ...result.meta.notes] },
      }
    : { ...result, next: `${result.next} ${notes.join(" ")}` };
};

const invalid = (message: string): ToolResult =>
  failure(new OutboundError("Invalid", message));

/** The checks or the view the input names, or why not. */
const chosenOf = (
  group: Group,
  keys: readonly string[],
  defaults: readonly string[],
  given: Json | undefined,
  redact: boolean
): readonly string[] | string => {
  const asList = Array.isArray(given) ? given : [given];
  const named = given === undefined || given === null ? defaults : asList;

  const wrong = named.find((key) => !isString(key) || !keys.includes(key));

  if (
    wrong !== undefined ||
    named.length === 0 ||
    (group.by === "view" && named.length > 1)
  ) {
    if (
      redact &&
      group.name === "person" &&
      (wrong === "account" || wrong === "timeline")
    ) {
      return `person with view "${wrong}" is unavailable while redact is on. Start the server with --no-redact to offer it; under redact, person accepts only a lead_ref`;
    }

    return `${group.name}: ${group.by} must be ${group.by === "view" ? "one of" : "a list of"} ${keys.map((key) => JSON.stringify(key)).join(", ")}`;
  }

  return named.filter(isString);
};

/** A refusal, said as a message, where a value was expected. */
const isMessage = <Value>(value: Value | string): value is string =>
  typeof value === "string";

interface MemberArgs {
  readonly args: JsonObject;
  readonly notes: readonly string[];
}

// Only the fields the member takes go to it; the others are named in a note.
const argsFor = (
  tool: OutboundTool,
  rest: JsonObject,
  key: string
): MemberArgs => {
  const own = propertiesOf(tool);
  const args: Record<string, Json> = {};
  const ignored: string[] = [];

  for (const [name, value] of Object.entries(rest)) {
    if (Object.hasOwn(own, name)) {
      args[name] = value;
    } else {
      ignored.push(name);
    }
  }

  return {
    args,
    notes:
      ignored.length === 0
        ? []
        : [
            `${ignored.join(", ")} not used: ${key} does not take ${ignored.length === 1 ? "it" : "them"}.`,
          ],
  };
};

interface Built {
  readonly group: Group;
  readonly present: ReadonlyMap<string, OutboundTool>;
  readonly redact: boolean;
  /** The member a view the instance lacks falls back to. */
  readonly fallback: string | undefined;
}

const runMember = async (
  scoping: Scoping,
  name: string,
  tool: OutboundTool,
  rest: JsonObject,
  scope: Json | undefined,
  options: ToolCallOptions | undefined
): Promise<ToolResult> => {
  // A tool listed as it is checks its own input, strays included.
  const own: MemberArgs = { args: rest, notes: [] };
  const { args, notes } = name === tool.name ? own : argsFor(tool, rest, name);

  const target = await scoped(scoping, tool, args, scope);

  return isMessage(target)
    ? invalid(target)
    : noted(await target.tool.call(target.args, options), [
        ...notes,
        ...target.notes,
      ]);
};

interface CheckCall {
  readonly rest: JsonObject;
  readonly scope: Json | undefined;
  readonly options: ToolCallOptions | undefined;
}

// One check after another, so the checks share the call's request cap.
const runChecks = async (
  scoping: Scoping,
  { fallback, present }: Built,
  chosen: readonly string[],
  { options, rest, scope }: CheckCall
): Promise<(readonly [string, ToolResult])[]> => {
  const results: (readonly [string, ToolResult])[] = [];

  // Checks run together share one cap; a check run alone keeps its own default.
  const cap =
    options?.maxRequests ??
    scoping.maxRequests ??
    (chosen.length > 1 ? DEFAULT_TOOL_REQUESTS : undefined);

  let spent = 0;

  for (const key of chosen) {
    const own = present.get(key);

    const tool =
      own ?? (fallback === undefined ? undefined : present.get(fallback));

    const left =
      cap === undefined || cap === Infinity ? undefined : cap - spent;

    if (left !== undefined && left <= 0) {
      results.push([
        key,
        failure(
          new OutboundError(
            "RateLimited",
            `${key} was not run: the checks before it spent the call's cap of ${cap} requests.`,
            { limit: "call", provider: scoping.provider }
          )
        ),
      ]);
      continue;
    }

    const shared = left !== undefined && chosen.length > 1;

    // SAFETY: keys only holds members present here or reached by the fallback.
    // oxlint-disable-next-line no-await-in-loop -- each check spends from what the ones before it left.
    const result = await runMember(
      scoping,
      key,
      tool as OutboundTool,
      rest,
      scope,
      left === undefined ? options : { ...options, maxRequests: left }
    );

    spent += requestsOf(result);

    const capped =
      shared && cap !== undefined
        ? sharedCapStop(
            result,
            key,
            cap,
            options?.maxRequests ?? scoping.maxRequests
          )
        : result;

    results.push([
      key,
      own === undefined
        ? noted(capped, [
            `view ${key} needs identifiers the redact plugin masks, so this is the masked ${fallback} view. Start the server with --no-redact for it.`,
          ])
        : capped,
    ]);
  }

  return results;
};

const mergedTool = (scoping: Scoping, built: Built): OutboundTool => {
  const { fallback, group, present, redact } = built;
  const redactPerson = redact && group.name === "person";

  const keys = group.members.flatMap((member) =>
    present.has(member.key) || fallback !== undefined ? [member.key] : []
  );

  // The group's default where this server has it, else its first member here.
  const listedDefault = group.default.filter((key) => keys.includes(key));

  const defaults =
    listedDefault.length > 0 || keys[0] === undefined
      ? listedDefault
      : [keys[0]];

  const properties = mergedProperties(group, present);

  const listedProperties = redactPerson
    ? Object.fromEntries(
        Object.entries(properties).filter(
          ([name]) => !REDACTED_PERSON_INPUTS.has(name)
        )
      )
    : properties;

  const tools = [...present.values()];
  const owned = new Set(Object.keys(unscoped(listedProperties)));

  // Required only when every member requires it.
  let required = tools[0] === undefined ? [] : [...requiredOf(tools[0])];

  for (const tool of tools) {
    const own = requiredOf(tool);

    required = required.filter((name) => own.includes(name));
  }

  return {
    call: async (given, options) => {
      const input = jsonInput(given ?? {});

      if (!isJsonObject(input)) {
        return invalid(`${group.name}: the input must be a JSON object`);
      }

      const { [group.by]: selected, scope, ...rest } = input;
      const chosen = chosenOf(group, keys, defaults, selected, redact);

      if (isMessage(chosen)) {
        return invalid(chosen);
      }

      if (redactPerson) {
        const blocked = [...REDACTED_PERSON_INPUTS].find((name) =>
          Object.hasOwn(rest, name)
        );

        if (blocked === "domain") {
          return invalid(
            'person: "domain" account lookup is unavailable while redact is on; use view "account" with --no-redact, or use a lead_ref with view "summary"'
          );
        }

        if (blocked !== undefined) {
          return invalid(
            `person: "${blocked}" is unavailable while redact is on; use a lead_ref with view "summary", or start the server with --no-redact for email/profile lookups`
          );
        }
      }

      const stray = Object.keys(rest).find((name) => !owned.has(name));

      if (stray !== undefined) {
        return invalid(
          `${group.name}: "${stray}" is not an input. It takes: ${[group.by, ...owned, "scope"].toSorted().join(", ")}`
        );
      }

      const results = await runChecks(scoping, built, chosen, {
        options,
        rest,
        scope,
      });

      const [only] = results;

      return listedNames(
        group.by === "view" && only !== undefined ? only[1] : combined(results),
        redact
      );
    },
    description: redactPerson
      ? "One person across campaigns and channels. Under redact, only view summary is offered, and it takes a lead ref another tool returned. Email and LinkedIn lookups, timeline and account views require --no-redact. Use thread_context to read a conversation."
      : group.description,
    // Each member parses its own input, so these are for listing only.
    fields: {
      [group.by]: z.string().optional(),
      scope: z.json().optional(),
    },
    name: group.name,
    needs: [...new Set(tools.flatMap((tool) => tool.needs))],
    parameters: {
      additionalProperties: false,
      properties: {
        [group.by]: selectorSchema(group, keys, defaults),
        ...unscoped(listedProperties),
        scope: scopeField(tools.some(takesCampaigns)),
      },
      required,
      ...(redactPerson
        ? { oneOf: [{ required: ["lead_ref"] }] }
        : group.inputRequirements),
      type: "object",
    },
  };
};

/** A tool listed as it is, with `scope` added and old names in its hints replaced. */
const scopedTool = (
  scoping: Scoping,
  tool: OutboundTool,
  redact: boolean
): OutboundTool => ({
  ...tool,
  call: async (given, options) => {
    const input = jsonInput(given ?? {});

    if (!isJsonObject(input)) {
      return tool.call(given, options);
    }

    const { scope, ...rest } = input;

    return listedNames(
      await runMember(scoping, tool.name, tool, rest, scope, options),
      redact
    );
  },
  description: withNewNames(tool.description),
  parameters: isJsonObject(tool.parameters)
    ? {
        ...tool.parameters,
        properties: {
          ...unscoped(propertiesOf(tool)),
          scope: scopeField(takesCampaigns(tool)),
        },
      }
    : tool.parameters,
});

/**
 * The listed tools for a set of built-in tools and insights. A tool in no
 * group is listed as it is; a group is listed when any of its members is.
 */
export const sharpen = (
  raw: readonly OutboundTool[],
  scoping: Scoping,
  redact = false
): Surface => {
  const byName = new Map(raw.map((tool) => [tool.name, tool]));
  const absorbed = new Set<string>();
  const covered = new Set<string>();
  const merged = new Map<string, OutboundTool>();
  const suppressed = new Set<string>();

  for (const group of GROUPS) {
    const present = new Map(
      group.members.flatMap((member) => {
        if (redact && group.name === "person" && member.key !== "summary") {
          suppressed.add(member.tool);

          return [];
        }

        const tool = byName.get(member.tool);

        return tool === undefined ? [] : [[member.key, tool] as const];
      })
    );

    if (present.size === 0) {
      continue;
    }

    for (const member of group.members) {
      absorbed.add(member.tool);
    }

    const fallback =
      group.name === "person" && present.has("summary") && !redact
        ? "summary"
        : undefined;

    for (const member of group.members) {
      if (fallback !== undefined && !present.has(member.key)) {
        covered.add(member.tool);
      }
    }

    merged.set(
      group.name,
      mergedTool(scoping, { fallback, group, present, redact })
    );
  }

  const tools = raw.flatMap((tool) => {
    if (Object.hasOwn(RENAMED, tool.name)) {
      return [
        unansweredReplies(
          scopedTool(scoping, tool, redact),
          byName.get("thread_context")
        ),
      ];
    }

    const group = GROUPS.find((each) =>
      each.members.some((member) => member.tool === tool.name)
    );

    if (group !== undefined) {
      const first = group.members.find((member) => byName.has(member.tool));
      const tool_ = merged.get(group.name);

      return first?.tool === tool.name && tool_ !== undefined ? [tool_] : [];
    }

    return absorbed.has(tool.name) ? [] : [scopedTool(scoping, tool, redact)];
  });

  return {
    covered,
    merged: new Map(
      [...CALLS].filter(
        ([name]) =>
          (byName.has(name) && !suppressed.has(name)) || covered.has(name)
      )
    ),
    tools,
  };
};
