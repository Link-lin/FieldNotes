import { route } from "@/server/core/http/route";
import { getAccountPreferences, updateAccountPreferences } from "@/server/modules/account/account.service";
import { accountPreferencesPatchSchema } from "@/shared/schemas";

/** BOOK-5: returns the signed-in account's booking reminder preferences and availability flags. */
export const GET = route({}, ({ db, actor }) => getAccountPreferences(db, actor));

/** BOOK-5: updates the signed-in account's opt-in booking reminder toggle and/or lead-time days. */
export const PATCH = route({ body: accountPreferencesPatchSchema }, ({ db, actor, body }) =>
  updateAccountPreferences(db, actor, body),
);
