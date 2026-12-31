// Compares the DNS records a domain needs (from Stalwart's zone, lib/admin/stalwart.getDomain) with
// what public resolvers answer, so an admin can see what is missing or wrong. Server-only.
import { Resolver } from "node:dns/promises";
import type { DnsRecord } from "./stalwart";

export type DnsStatus = "ok" | "missing" | "different" | "unknown";
export type DnsCheck = DnsRecord & { status: DnsStatus; found: string[] };

const TIMEOUT_MS = 4000;

function resolver(): Resolver {
  const r = new Resolver({ timeout: TIMEOUT_MS, tries: 2 });
  r.setServers(["1.1.1.1", "8.8.8.8"]);
  return r;
}

const norm = (v: string) => v.trim().replace(/\.$/, "").replace(/\s+/g, " ").toLowerCase();
/** TXT values are compared without spaces around separators ("v=spf1 mx -all" vs "v=spf1  mx -all"). */
const normTxt = (v: string) => v.replace(/\s*;\s*/g, ";").replace(/\s+/g, " ").trim();

async function lookup(r: Resolver, rec: DnsRecord): Promise<string[] | null> {
  switch (rec.type) {
    case "MX":
      return (await r.resolveMx(rec.name)).map((m) => `${m.priority} ${norm(m.exchange)}`);
    case "TXT":
      return (await r.resolveTxt(rec.name)).map((chunks) => chunks.join(""));
    case "CNAME":
      return (await r.resolveCname(rec.name)).map(norm);
    case "SRV":
      return (await r.resolveSrv(rec.name)).map((s) => `${s.priority} ${s.weight} ${s.port} ${norm(s.name)}`);
    case "TLSA": {
      const fn = (r as unknown as { resolveTlsa?: (n: string) => Promise<{ certUsage: number; selector: number; match: number; data: ArrayBuffer }[]> }).resolveTlsa;
      if (!fn) return null;
      return (await fn.call(r, rec.name)).map((t) => `${t.certUsage} ${t.selector} ${t.match} ${Buffer.from(t.data).toString("hex")}`);
    }
    default:
      return null;
  }
}

function matches(rec: DnsRecord, found: string[]): boolean {
  if (rec.type === "TXT") {
    const want = normTxt(rec.value);
    // A domain may carry several TXT records; SPF/DMARC/… must match the one of the same kind.
    return found.some((f) => normTxt(f) === want);
  }
  const want = norm(rec.value);
  return found.some((f) => norm(f) === want);
}

/** Same kind of TXT (e.g. another SPF) present but with a different value. */
function sameKind(rec: DnsRecord, found: string[]): boolean {
  if (rec.type !== "TXT") return found.length > 0;
  const tag = /^v=[A-Za-z0-9]+/.exec(rec.value)?.[0]?.toLowerCase();
  return tag ? found.some((f) => f.toLowerCase().startsWith(tag)) : found.length > 0;
}

export async function checkDns(records: DnsRecord[]): Promise<DnsCheck[]> {
  const r = resolver();
  // TLSA records repeat per port; checking each one is still cheap (a handful of queries).
  return Promise.all(
    records.map(async (rec): Promise<DnsCheck> => {
      try {
        const found = await lookup(r, rec);
        if (found == null) return { ...rec, status: "unknown", found: [] };
        if (matches(rec, found)) return { ...rec, status: "ok", found };
        return { ...rec, status: sameKind(rec, found) ? "different" : "missing", found };
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "ENODATA" || code === "ENOTFOUND") return { ...rec, status: "missing", found: [] };
        return { ...rec, status: "unknown", found: [] };
      }
    }),
  );
}
