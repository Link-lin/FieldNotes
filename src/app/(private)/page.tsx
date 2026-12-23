import { pageActor } from "@/server/auth/session";
import { dashboardForPage } from "@/server/modules/dashboard/dashboard.service";
import { weatherOn } from "@/server/modules/weather/forecast.service";
import { Dashboard, type Filter } from "@/features/dashboard/Dashboard/Dashboard";

const FILTERS = ["all", "upcoming", "ongoing", "past"] as const;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ focus?: string; filter?: string }>;
}) {
  const actor = await pageActor();
  const [data, { focus, filter }] = await Promise.all([dashboardForPage(actor), searchParams]);
  const initialFilter: Filter = FILTERS.find((f) => f === filter) ?? "all";
  const focusId = focus && data.trips.some((t) => t.id === focus) ? focus : null;
  return <Dashboard data={data} focus={focusId} initialFilter={initialFilter} weatherOn={weatherOn()} />;
}
