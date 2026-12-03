import { redirect } from "next/navigation";
import { pageActor } from "@/server/auth/session";
import { getDb } from "@/server/core/db/client";
import { aiConfig } from "@/server/core/env";
import { getNewTripDraftState } from "@/server/modules/ai/draft-run-manager";
import { getGmailStatus } from "@/server/modules/gmail/gmail.service";
import { recentCurrencies } from "@/server/modules/trips/budget.repository";
import { NewTripWorkspace } from "@/features/trips/NewTripWorkspace/NewTripWorkspace";
import type { GmailBannerStatus } from "@/shared/dto";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "New trip | Field Notes",
};

function parseGmailBanner(raw: string | string[] | undefined): GmailBannerStatus | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (val === "connected" || val === "cancelled" || val === "error") return val;
  return null;
}

export default async function NewTripRoute({ searchParams }: { searchParams: Promise<{ gmail?: string | string[] }> }) {
  const actor = await pageActor();
  if (!actor.isOwner) redirect("/");
  const db = getDb();
  const [params, currencies, gmailStatus, draftState] = await Promise.all([
    searchParams,
    recentCurrencies(db, actor.userId),
    getGmailStatus(db, actor.userId),
    getNewTripDraftState(db, actor),
  ]);
  return (
    <NewTripWorkspace
      aiConfigured={aiConfig() !== null}
      recentCurrencies={currencies}
      initialGmailStatus={gmailStatus.status}
      initialGmailBanner={parseGmailBanner(params.gmail)}
      initialDraftState={draftState}
    />
  );
}
