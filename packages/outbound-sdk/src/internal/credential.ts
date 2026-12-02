// A non-secret name for the credential behind an adapter, so a store shared
// by two accounts keeps their entries apart even when both carry the default
// workspace label.

import { hmacSha256Hex } from "./sha256.ts";

// A fixed salt: the fingerprint must be the same in every process, so a cache
// or checkpoint written by one run is found by the next.
const SALT = new TextEncoder().encode("outbound-sdk:credential:v1");

/**
 * Sixteen hex characters of an HMAC-SHA-256 over the secrets, or `undefined`
 * when the adapter holds none (the memory adapter). One way: the key cannot
 * be got back from it, and it is safe to put in a store key or a log.
 */
export const credentialFingerprint = (
  secrets: readonly string[],
  scope?: string | undefined
): string | undefined => {
  const held = [
    ...new Set(secrets.filter((secret) => secret !== "")),
  ].toSorted();

  return held.length === 0
    ? undefined
    : hmacSha256Hex(
        SALT,
        (scope === undefined ? held : [...held, scope]).join("\u001F")
      ).slice(0, 16);
};
