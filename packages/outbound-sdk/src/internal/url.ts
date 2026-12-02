/** A list is sent as the key repeated, once per item. */
export type QueryValue =
  | string
  | number
  | boolean
  | readonly string[]
  | null
  | undefined;

/** Joins a base URL and a path and appends the defined query values. */
export const buildUrl = (
  baseUrl: string,
  path: string,
  query: Readonly<Record<string, QueryValue>> = {}
): string => {
  const url = new URL(
    `${baseUrl.replace(/\/+$/u, "")}/${path.replace(/^\/+/u, "")}`
  );

  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        url.searchParams.append(key, item);
      }
    } else if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  return url.toString();
};

const decode = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    // A stray `%` is not an escape; the segment is kept as it was written.
    return segment;
  }
};

// A profile URL anywhere in the text, such as `see https://www.linkedin.com/in/jo`.
// The host must start the candidate: not after a word character, dot, dash or
// a URL's own `/`, `=`, `@`, `%`, `&`, `?` or `#`. So `notlinkedin.com`,
// `x.linkedin.com.evil.example` and `https://t.example/?next=linkedin.com/in/jo`
// are not profiles.
const CANDIDATE =
  /(?<![\w.\-=/@%&?#])(?:https?:\/\/)?(?:[\w-]+\.)*linkedin\.com\/(?:in|pub)\/[^\s?#"'<>(),;]+/iu;

/** The first profile URL in the text, as a URL, or `null`. */
const parseUrl = (text: string): URL | null => {
  const found = CANDIDATE.exec(text)?.[0].replace(/\.+$/u, "");

  if (found === undefined) {
    return null;
  }

  const full = /^https?:\/\//iu.test(found) ? found : `https://${found}`;

  return URL.canParse(full) ? new URL(full) : null;
};

/**
 * The part of a LinkedIn profile URL that names the person, lowercased, or
 * `null` when the text is not a profile URL on a linkedin.com host. Two URLs
 * for the same person can differ in scheme, host prefix, trailing slash and
 * query; the slug does not. An `/in/` profile is named by its one segment. An
 * old `/pub/<name>/<a>/<b>/<c>` profile is named by all of its segments, since
 * the name alone is shared by many people. A segment that is not valid
 * percent-encoding is kept undecoded.
 */
export const profileSlug = (url: string | null | undefined): string | null => {
  const parsed = url === null || url === undefined ? null : parseUrl(url);

  if (
    parsed === null ||
    (parsed.protocol !== "https:" && parsed.protocol !== "http:")
  ) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();

  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) {
    return null;
  }

  const [kind, ...rest] = parsed.pathname.split("/").filter(Boolean);
  const segments = kind?.toLowerCase() === "pub" ? rest : rest.slice(0, 1);

  if (
    (kind?.toLowerCase() !== "in" && kind?.toLowerCase() !== "pub") ||
    segments.length === 0
  ) {
    return null;
  }

  return segments.map((segment) => decode(segment).toLowerCase()).join("/");
};

/** A profile URL for a slug from `profileSlug`: `/pub/` when it has several segments. */
export const linkedinProfileUrl = (slug: string): string => {
  const path = slug.split("/").map(encodeURIComponent).join("/");

  return `https://www.linkedin.com/${slug.includes("/") ? "pub" : "in"}/${path}`;
};
