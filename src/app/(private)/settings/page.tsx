import { appleEnabled } from "@/server/auth/apple";
import { signIn } from "@/server/auth/auth";
import { currentSession, pageActor } from "@/server/auth/session";
import { wechatEnabled } from "@/server/auth/wechat";
import { getDb } from "@/server/core/db/client";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { SettingsPage } from "@/features/settings/SettingsPage/SettingsPage";

export const dynamic = "force-dynamic";

export default async function SettingsRoute() {
  const actor = await pageActor();
  const apple = appleEnabled();
  const wechat = wechatEnabled();
  const [session, dash, linkedRows] = await Promise.all([
    currentSession(),
    getDashboard(getDb(), actor),
    apple || wechat
      ? getDb().selectFrom("Account").select("provider").where("userId", "=", actor.userId).execute()
      : Promise.resolve(null),
  ]);
  const user = session?.user;
  const linked = linkedRows ? new Set(linkedRows.map((r) => r.provider)) : null;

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
