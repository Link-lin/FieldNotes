import { appleEnabled } from "@/server/auth/apple";
import { signIn } from "@/server/auth/auth";
import { currentSession, pageActor } from "@/server/auth/session";
import { wechatEnabled } from "@/server/auth/wechat";
import { getDb } from "@/server/core/db/client";
import { getAccountPreferences } from "@/server/modules/account/account.service";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { getGmailStatus } from "@/server/modules/gmail/gmail.service";
import { SettingsPage } from "@/features/settings/SettingsPage/SettingsPage";
import type { GmailBannerStatus } from "@/shared/dto";

export const dynamic = "force-dynamic";

export const metadata = { title: "Settings | Field Notes" };

function parseGmailBanner(raw: string | string[] | undefined): GmailBannerStatus | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === "connected" || val === "cancelled" || val === "error") return val;
  return null;
}

export default async function SettingsRoute({
  searchParams,
}: {
  searchParams: Promise<{ gmail?: string | string[] }>;
}) {
  const actor = await pageActor();
  const apple = appleEnabled();
  const wechat = wechatEnabled();
  const db = getDb();
  const [params, session, dash, gmailStatus, preferences, linkedRows] = await Promise.all([
    searchParams,
    currentSession(),
    getDashboard(db, actor),
    getGmailStatus(db, actor.userId),
    getAccountPreferences(db, actor),
    apple || wechat
      ? db.selectFrom("Account").select("provider").where("userId", "=", actor.userId).execute()
      : Promise.resolve(null),
  ]);
  const user = session?.user;
  const linked = linkedRows ? new Set(linkedRows.map((r) => r.provider)) : null;
  const gmailBanner = parseGmailBanner(params.gmail);

  async function connectGoogle() {
    "use server";
    await signIn("google", { redirectTo: "/settings" });
  }

  async function connectApple() {
    "use server";
    await signIn("apple", { redirectTo: "/settings" });
  }

  async function connectWeChat() {
    "use server";
    await signIn("wechat", { redirectTo: "/settings" });
  }

  return (
    <SettingsPage
      name={user?.name ?? actor.email ?? "You"}
      email={user?.email ?? actor.email ?? ""}
      ownedCount={dash.trips.filter((t) => t.role === "owner").length}
      sharedCount={dash.trips.filter((t) => t.role !== "owner").length}
      gmailStatus={gmailStatus}
      gmailBanner={gmailBanner}
      preferences={preferences}
      methods={
        linked
          ? {
              hasEmail: Boolean(user?.email),
              options: [
                { name: "Google", connected: linked.has("google"), connect: connectGoogle },
                ...(apple ? [{ name: "Apple", connected: linked.has("apple"), connect: connectApple }] : []),
                ...(wechat ? [{ name: "WeChat", connected: linked.has("wechat"), connect: connectWeChat }] : []),
              ],
            }
          : null
      }
    />
  );
}
