// outbound-sdk/cli: the `outbound` command and the local MCP server.

import path from "node:path";

import type { Adapter } from "../internal/adapter.ts";
import { readEnv } from "../internal/env.ts";
import { OutboundError } from "../internal/errors.ts";
import type { LeadFieldMap } from "../internal/lead-fields.ts";
import { createOutbound } from "../internal/outbound/create.ts";
import type { OutboundOptions } from "../internal/outbound/outbound.ts";
import { fromEnv } from "../loader/index.ts";
import { PROVIDER_ENV } from "../providers/index.ts";
import { parse } from "./args.ts";
import { COMMANDS } from "./commands.ts";
import { insightToolCaps, setupFor } from "./config.ts";
import { runDoctor } from "./doctor.ts";
import { requestCounter } from "./envelope.ts";
import type { RunFacts } from "./envelope.ts";
import { exitCode, writeRenderedFailure } from "./exit-status.ts";
import { machineEnv } from "./install-env.ts";
import type { InstallSettings } from "./install-env.ts";
import { runInstall } from "./install.ts";
import { printAnswer, printFailure, printLine } from "./output.ts";
import { throttleMonitor } from "./progress.ts";
import { listProviders } from "./provider-list.ts";
import { namedTools, serve } from "./serve.ts";
import { runNpm, runSelf } from "./update.ts";

export { defineConfig } from "./config.ts";

export type { CliConfig } from "./config.ts";

export { createMcpServer, PROTOCOL_VERSIONS } from "./mcp.ts";

export { OUTPUT_SCHEMA } from "./mcp-answers.ts";

export type { McpServer, McpServerOptions } from "./mcp.ts";

export { serveStdio } from "./stdio.ts";

export { DEFAULT_TIME_BUDGET_MS, toolCallScope } from "./tool-call.ts";

export type { ToolCallScope } from "./tool-call.ts";

export { describeWait, throttleMonitor } from "./progress.ts";

export type { ThrottleMonitor, ThrottleTotal } from "./progress.ts";

export type { NpmRunner } from "./update.ts";

export type { InstallSettings } from "./install-env.ts";

export type { StdioOptions } from "./stdio.ts";

const checkConfiguredAdapterSelection = (
  configuredAdapter: Adapter | undefined,
  flags: {
    readonly config?: string | undefined;
    readonly provider?: string | undefined;
  },
  note: (text: string) => void
): void => {
  if (configuredAdapter === undefined) {
    return;
  }

  const file = path.basename(flags.config ?? "outbound.config");

  if (flags.provider !== undefined) {
    throw new OutboundError(
      "Invalid",
      `--provider cannot be combined with a config that sets adapter or adapters (${file}); remove one of them`
    );
  }

  if (readEnv(PROVIDER_ENV) !== undefined) {
    note(
      `${PROVIDER_ENV} is ignored because the config file ${file} sets adapter or adapters.`
    );
  }
};

/** The adapter a run reads: a test's, then the config file's, then the environment's. */
const chooseAdapter = async (
  injected: Adapter | undefined,
  configuredAdapter: Adapter | undefined,
  flags: {
    readonly config?: string | undefined;
    readonly provider?: string | undefined;
  },
  leadFields: LeadFieldMap | undefined,
  note: (text: string) => void
): Promise<Adapter> => {
  checkConfiguredAdapterSelection(configuredAdapter, flags, note);

  return (
    injected ??
    configuredAdapter ??
    (await fromEnv({ leadFields, provider: flags.provider }))
  );
};

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Opens standard input as lines. Called only by `outbound mcp`, so other commands exit when done. */
  readonly stdin?: (() => AsyncIterable<string> | Iterable<string>) | undefined;
  /** Replaces the adapter the environment would choose. Meant for tests. */
  readonly adapter?: Adapter | undefined;
  /** Replaces the `fetch` vendor requests are sent with. Meant for tests. */
  readonly fetch?: OutboundOptions["fetch"];
  /** Replaces the clock and timers rate limit waits use. Meant for tests. */
  readonly runtime?: OutboundOptions["runtime"];
  /** Runs npm for `outbound update` and resolves to its output. Meant for tests. */
  readonly npm?: ((args: readonly string[]) => Promise<string>) | undefined;
  /** Waits between `outbound update` install retries. Meant for tests. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /** The HOME, PATH, project and skills folder `outbound install` uses. Meant for tests. */
  readonly install?: InstallSettings | undefined;
}

/** Runs the CLI. Returns the process exit code. */
export const run = async (
  argv: readonly string[],
  io: CliIo
): Promise<number> => {
  const counter = requestCounter();
  // A wait on a rate limit goes to stderr, so a slow read never looks hung.
  const monitor = throttleMonitor(io.runtime?.now ?? Date.now, io.stderr);
  let provider: string | null = null;

  const facts = (): RunFacts => ({
    provider,
    requests: counter.sent(),
    throttledMs: monitor.total().ms,
  });

  let named: string | undefined;

  try {
    const { help, name, rest, values } = parse(argv);
    named = name;

    if (await runSelf(name, values, io.npm ?? runNpm, io.stdout, io.sleep)) {
      return 0;
    }

    if (name === "install" && values.help !== true) {
      return await runInstall(values, io.stdout, machineEnv(io.install));
    }

    if (help !== undefined) {
      io.stdout(help);

      return 0;
    }

    if (name === "providers") {
      printAnswer(io, listProviders(), values, facts());

      return 0;
    }

    if (name === "doctor") {
      const deps = { ...io, hooks: monitor.hooks, note: io.stderr };
      const answer = await runDoctor(values, { ...deps, plugins: [counter] });

      printAnswer(io, answer, values, facts());
      writeRenderedFailure(io.stderr, answer);

      return exitCode(answer, false);
    }

    // `parse` refused an unknown command, so no command here is `mcp`.
    const command = name === undefined ? undefined : COMMANDS.get(name);

    const {
      adapter: configuredAdapter,
      leadFields,
      plugins,
      rateLimitStore,
    } = await setupFor(values, command === undefined, io.stderr);

    const adapter = await chooseAdapter(
      io.adapter,
      configuredAdapter,
      values,
      leadFields,
      io.stderr
    );

    // Innermost, so it counts each request the engine sends, cache hits not.
    if (command !== undefined) {
      plugins.push(counter);
    }

    const outbound = createOutbound({
      adapter,
      fetch: io.fetch,
      hooks: monitor.hooks,
      plugins,
      rateLimitStore,
      runtime: io.runtime,
    });

    ({ provider } = outbound);

    if (command === undefined) {
      // The same instance without redact, to tell which tools redact left out.
      const unmasked = plugins.some((plugin) => plugin.name === "redact")
        ? createOutbound({
            adapter,
            plugins: plugins.filter((plugin) => plugin.name !== "redact"),
          })
        : undefined;

      await serve(
        outbound,
        { ...io, throttled: monitor.total, timeBudget: values["time-budget"] },
        unmasked,
        namedTools(values.tools),
        // A tool call may spend what --max-requests allows, which replaces an insight's default cap.
        insightToolCaps(values, true)
      );

      return 0;
    }

    const answer = await command.run(outbound, {
      emit: (record) => printLine(io.stdout, record, values),
      flags: values,
      note: io.stderr,
      positionals: rest,
    });

    printAnswer(io, answer, values, facts());
    writeRenderedFailure(io.stderr, answer);

    return exitCode(answer, values["fail-on-findings"] === true);
  } catch (error) {
    const code = OutboundError.is(error) ? error.code : "Error";
    const message = error instanceof Error ? error.message : String(error);
    const partial = OutboundError.is(error) ? error.partial : undefined;
    const cursor = partial === undefined ? undefined : (partial.cursor ?? null);

    printFailure(io, { argv, name: named }, { code, cursor, message }, facts());

    return 1;
  }
};
