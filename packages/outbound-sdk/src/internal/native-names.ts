// Adds a name beside a numeric code on each item of a native list response,
// from a table the catalog carries. Only adds: a key the vendor sent stays.

import { isJsonObject } from "./json.ts";
import type { Json, JsonObject } from "./json.ts";
import type { NativeNames } from "./native.ts";

const nameItem = (item: Json, names: NativeNames): Json => {
  if (!isJsonObject(item) || Object.hasOwn(item, names.into)) {
    return item;
  }

  const code = item[names.field];
  const key = code === undefined || code === null ? "" : String(code);

  return {
    ...item,
    [names.into]: Object.hasOwn(names.values, key)
      ? (names.values[key] ?? null)
      : null,
  };
};

/** A copy of `data` with each item named, or `data` itself when it has no list of items. */
export const applyNames = (data: Json, names: NativeNames): Json => {
  if (!isJsonObject(data)) {
    return data;
  }

  const items = data[names.list];

  if (!Array.isArray(items)) {
    return data;
  }

  const named: JsonObject = {
    ...data,
    [names.list]: items.map((item) => nameItem(item, names)),
  };

  return named;
};
