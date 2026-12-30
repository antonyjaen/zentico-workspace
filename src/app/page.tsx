import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { hostedAgents } from "@/lib/mcp/agent";
import { hostedAvailable } from "@/lib/mcp/hosted";
import { shellOf } from "@/lib/ui/service";
import { appHref, SAFE_COOKIE } from "@/lib/ui/workspace";

/**
 * Landing app after sign-in: ui.json shell.home (Mail by default, and in safe mode). With the
 * built-in assistant on and no home of their own choosing, people land in the Assistant.
 */
export default async function Home() {
  let target = "/mail";
  try {
    const session = await getSession();
    const safe = (await cookies()).get(SAFE_COOKIE)?.value === "1";
    if (session && !safe) {
      const home = shellOf(session.email).prefs.home;
      const email = session.email.toLowerCase();
      const assistant = !home && hostedAvailable(email) && hostedAgents().some((h) => h.email === email);
      target = assistant ? "/assistant" : appHref(home);
    }
  } catch (e) {
    console.error("[ui] home:", e instanceof Error ? e.message : e);
  }
  redirect(target);
}
