/** Normalize a campaign name for case-insensitive matching across vendors. */
export const foldCampaignName = (value: string): string =>
  value.normalize("NFKC").toLocaleLowerCase("und");
