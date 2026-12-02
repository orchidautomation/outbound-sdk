// A resolver for Node, to copy into your own project. The SDK has none built
// in. Passing it to mailGateways makes real DNS requests.
import { resolveMx } from "node:dns/promises";

import type { MxRecord, ResolveMx } from "outbound-sdk/insights";

export const nodeResolveMx =
  (lookup: (domain: string) => Promise<MxRecord[]> = resolveMx): ResolveMx =>
  async (domain) => {
    try {
      return await lookup(domain);
    } catch (error) {
      // ENODATA: the domain exists and has no MX records. Any other error,
      // a domain that does not resolve included, is a failed lookup.
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENODATA"
      ) {
        return [];
      }

      throw error;
    }
  };
