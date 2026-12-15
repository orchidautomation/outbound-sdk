import process from "node:process";

import { outbound } from "./cli.ts";

// As on a machine with no keys: the helper selects the in-memory adapter, and
// doctor reads the environment's own keys, so this clears them. No request is sent.
delete process.env.OUTBOUND_SDK_PROVIDER;

// Where the key file would be. No such folder exists here, so no key is read.
process.env.XDG_CONFIG_HOME = "/home/you/.config";

for (const name of [
  "INSTANTLY_API_KEY",
  "SMARTLEAD_API_KEY",
  "HEYREACH_API_KEY",
  "EMAILBISON_API_KEY",
]) {
  Reflect.deleteProperty(process.env, name);
}

// One row per vendor. A missing key is information, so the exit code is 0.
await outbound("doctor");

// The same rows as text, for a person.
await outbound("doctor", "--card");
