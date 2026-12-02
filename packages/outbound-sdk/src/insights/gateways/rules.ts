// Which mail gateway an MX hostname belongs to. Plain data, so a caller can
// add rules of their own in front of these.

export interface MailGatewayRule {
  /** The name the results and the rollup carry. */
  readonly gateway: string;
  /**
   * Domains of the gateway's MX hosts, lowercase. A host matches when it is
   * one of them or ends with `.` and one of them.
   */
  readonly suffixes: readonly string[];
}

/** The built-in rules. The first rule that matches a host wins. */
export const MAIL_GATEWAY_RULES: readonly MailGatewayRule[] = [
  {
    gateway: "Mimecast",
    suffixes: ["mimecast.com", "mimecast.co.za", "mimecast-offshore.com"],
  },
  {
    gateway: "Proofpoint",
    suffixes: ["pphosted.com", "ppe-hosted.com", "gpphosted.com"],
  },
  {
    gateway: "Microsoft 365",
    suffixes: ["protection.outlook.com", "mx.microsoft"],
  },
  { gateway: "Google", suffixes: ["google.com", "googlemail.com"] },
  { gateway: "Barracuda", suffixes: ["barracudanetworks.com"] },
  { gateway: "Cisco IronPort", suffixes: ["iphmx.com"] },
  { gateway: "Trend Micro", suffixes: ["trendmicro.com", "trendmicro.eu"] },
  { gateway: "Broadcom/Symantec", suffixes: ["messagelabs.com"] },
];
