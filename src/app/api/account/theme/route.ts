import { route } from "@/server/core/http/route";
import { setAccountTheme } from "@/server/modules/account/account.service";
import { accountThemeSchema } from "@/shared/schemas";

/** THEME-3: saves the signed-in account's chosen theme and returns `{ theme }`. */
export const PATCH = route({ body: accountThemeSchema }, ({ db, actor, body }) =>
  setAccountTheme(db, actor, body.theme),
);
