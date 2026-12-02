// A vendor reads an opt-in flag such as `with_passwords` from the query. A
// framework may read a repeated key as its last value or as a list, and `name[]`
// or `name[0]` as the same key, so a guard has to judge every spelling and
// every value, not the first.

const LIST_SUFFIX = /\[\d*\]$/u;

/**
 * `true` when the query switches `name` on: any spelling of the key
 * (`name`, `name[]`, `name[0]`, in any case) carries any value other than
 * exactly `false`.
 */
export const flagIsOn = (query: URLSearchParams, name: string): boolean => {
  const wanted = name.toLowerCase();

  for (const [key, value] of query) {
    if (
      key.toLowerCase().replace(LIST_SUFFIX, "") === wanted &&
      value.trim().toLowerCase() !== "false"
    ) {
      return true;
    }
  }

  return false;
};
