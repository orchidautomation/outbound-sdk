import type { CaseStatus, Status } from "./case.ts";

export interface KnownOfflineFailure {
  readonly issue: string;
  readonly detail: string;
  readonly reason: string;
}

export const KNOWN_OFFLINE_FAILURES = {
  "7": {
    detail: "3 of 5 leads with a reply read with no messages in thread_context",
    issue: "OUT-149",
    reason:
      "The offline reply fixtures include lead refs that currently resolve to empty threads; OUT-149 tracks reply and thread reference handling.",
  },
} as const satisfies Readonly<Record<string, KnownOfflineFailure>>;

export interface OfflineFailureCandidate {
  readonly id: number;
  readonly issue: string;
  readonly status: Status;
  readonly detail: string;
}

/** Only the exact, issue-linked offline symptom is classified as known. */
export const offlineFailureStatus = (
  candidate: OfflineFailureCandidate,
  live: boolean
): CaseStatus => {
  if (live || candidate.status !== "fail") {
    return candidate.status;
  }

  const expected = Object.entries(KNOWN_OFFLINE_FAILURES).find(
    ([id]) => id === String(candidate.id)
  )?.[1];

  return expected !== undefined &&
    expected.issue === candidate.issue &&
    expected.detail === candidate.detail
    ? "known"
    : candidate.status;
};
