import { NEEDS_CONNECTION } from "@/lib/api";
import styles from "./NeedsConnection.module.css";

/** TRIP-13: said on a control that is off because the server can't be reached. */
export const NeedsConnection = () => <span className={styles.note}>{NEEDS_CONNECTION}</span>;
