import { signOut } from "@/server/auth/auth";
import { getDb } from "@/server/core/db/client";
import { currentSession, currentTheme, pageActor } from "@/server/auth/session";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { AppHeader } from "@/components/layout/AppHeader/AppHeader";
import { AppShell } from "@/components/layout/AppShell/AppShell";
import { OfflineBanner } from "@/components/layout/OfflineBanner/OfflineBanner";
import { ThemeProvider } from "@/components/layout/ThemeProvider/ThemeProvider";
import { ToastProvider } from "@/components/ui/Toast/Toast";

export const dynamic = "force-dynamic";

/** Signed-in shell. A redirect here is a convenience; every page and route re-checks access. */
export default async function PrivateLayout({ children }: { children: React.ReactNode }) {
  const actor = await pageActor();
  const [session, theme, dash] = await Promise.all([currentSession(), currentTheme(), getDashboard(getDb(), actor)]);
  const user = session?.user;

  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/sign-in?signedOut=1" });
  }

  return (
    <ToastProvider>
      <ThemeProvider initialTheme={theme}>
        <AppShell
          header={
            <>
              <OfflineBanner />
              <AppHeader
                name={user?.name ?? actor.email ?? "You"}
                email={user?.email ?? actor.email ?? ""}
                ownedCount={dash.trips.filter((t) => t.role === "owner").length}
                sharedCount={dash.trips.filter((t) => t.role !== "owner").length}
                signOut={doSignOut}
              />
            </>
          }
        >
          {children}
        </AppShell>
      </ThemeProvider>
    </ToastProvider>
  );
}
