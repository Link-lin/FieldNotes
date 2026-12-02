import { redirect } from "next/navigation";
import { pageActor } from "@/server/auth/session";
import { getDb } from "@/server/core/db/client";
import { aiConfig } from "@/server/core/env";
import { recentCurrencies } from "@/server/modules/trips/budget.repository";
import { NewTripWorkspace } from "@/features/trips/NewTripWorkspace/NewTripWorkspace";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "New trip | Field Notes",
};

export default async function NewTripRoute() {
  const actor = await pageActor();
  if (!actor.isOwner) redirect("/");
  const currencies = await recentCurrencies(getDb(), actor.userId);
  return <NewTripWorkspace aiConfigured={aiConfig() !== null} recentCurrencies={currencies} />;
}
