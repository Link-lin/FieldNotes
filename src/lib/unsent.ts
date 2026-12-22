import { createContext, useContext } from "react";

/** TRIP-13: ids of the things on this page whose changes the server doesn't have yet. */
export type Unsent = {
  /** Every one: what would need the server to know it (editing, deleting) is not offered yet. */
  ids: ReadonlySet<string>;
  /** Those that had to wait for the connection, which say so. */
  held: ReadonlySet<string>;
};
const NONE: ReadonlySet<string> = new Set();
export const UnsentContext = createContext<Unsent>({ ids: NONE, held: NONE });
export const useUnsent = () => useContext(UnsentContext);
export const WAITING = "Waiting to send";
