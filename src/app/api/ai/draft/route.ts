import { route } from "@/server/core/http/route";
import {
  clearNewTripDraftState,
  getNewTripDraftState,
  saveNewTripDraftState,
} from "@/server/modules/ai/draft-run-manager";
import { persistedNewTripDraftSchema } from "@/shared/ai-chat";

/** CHAT-10: load the owner's saved `/trips/new` draft and any active background AI run. */
export const GET = route({ ownerAccount: true }, ({ db, actor }) => getNewTripDraftState(db, actor));

/** CHAT-10: persist form/item edits to the owner's `/trips/new` draft. */
export const PUT = route({ ownerAccount: true, body: persistedNewTripDraftSchema }, ({ db, actor, body }) =>
  saveNewTripDraftState(db, actor, body),
);

/** CHAT-10: cancel any active draft AI run and clear the saved `/trips/new` draft. */
export const DELETE = route({ ownerAccount: true }, ({ db, actor }) => clearNewTripDraftState(db, actor));
