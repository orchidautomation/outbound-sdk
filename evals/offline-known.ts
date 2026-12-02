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
  "27": {
    detail:
      "10 provider-day counts where campaign rows do not add up to the workspace row",
    issue: "OUT-251",
    reason:
      "The offline campaign and sender day fixtures do not form one coherent workspace with the aggregate rows. This limitation is tracked here; the invariant remains enabled.",
  },
  "28": {
    detail:
      "instantly, heyreach return fewer than 14 day rows and nothing says whether a missing day is 0 or unreported",
    issue: "OUT-167",
    reason:
      "The offline stats fixtures omit provider-day rows without saying whether an absent day means zero or unreported; OUT-167 tracks dense daily rows and missing-day semantics.",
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
