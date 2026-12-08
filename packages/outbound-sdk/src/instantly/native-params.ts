// What the entries of the Instantly native catalog share: the paging
// parameters and the address of a reference page.

import { inQuery } from "../internal/native.ts";
import type { NativePaging } from "../internal/native.ts";

/** The cursor paging every Instantly list shares. */
export const PAGE = {
  limit: inQuery("number", "Page size, 1 to 100."),
  starting_after: inQuery(
    "string",
    "The next_starting_after of the previous page."
  ),
};

/** How a list answers: `items` and `next_starting_after`, up to 100 a page. */
export const CURSOR_PAGING = {
  cursor: "starting_after",
  items: "items",
  next: "next_starting_after",
  size: { most: 100, param: "limit" },
} as const satisfies NativePaging;

/** The company lists answer `data` where every other list answers `items`. */
export const DATA_PAGING = {
  ...CURSOR_PAGING,
  items: "data",
} as const satisfies NativePaging;

/** The reference page of one endpoint, from its path under `api-reference/`. */
export const docs = (page: string): string =>
  `https://developer.instantly.ai/api-reference/${page}`;
