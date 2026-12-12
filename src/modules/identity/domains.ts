import { resolveTxt } from "node:dns/promises";

/** TXT lookup seam so tests never touch DNS. */
export type TxtResolver = (host: string) => Promise<string[][]>;
let resolver: TxtResolver = (host) => resolveTxt(host);
export const setTxtResolver = (r: TxtResolver | undefined): void => void (resolver = r ?? ((host) => resolveTxt(host)));

export const VERIFY_PREFIX = "_kan-verify";
export const verifyHost = (domain: string): string => `${VERIFY_PREFIX}.${domain}`;
export const verifyValue = (token: string): string => `kan-verify=${token}`;

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Free mail providers can never be claimed: anyone can hold an address there. */
const PUBLIC_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com", "aol.com"]);

export const normaliseDomain = (value: string): string | null => {
  const d = value.trim().toLowerCase().replace(/^@/, "");
  return DOMAIN.test(d) && !PUBLIC_MAIL.has(d) ? d : null;
};
export const emailDomain = (email: string): string | null => {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).trim().toLowerCase() : null;
};

/** True when the domain publishes the expected TXT record. DNS failures count as "not verified", never as an error leak. */
export async function txtRecordPresent(domain: string, token: string): Promise<boolean> {
  try {
    const records = await resolver(verifyHost(domain));
    return records.some((chunks) => chunks.join("") === verifyValue(token));
  } catch {
    return false;
  }
}
