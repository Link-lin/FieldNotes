import { Logo } from "@/components/ui/Logo/Logo";
import { OfflineLabel } from "../OfflineLabel/OfflineLabel";
import { AccountMenu } from "./AccountMenu/AccountMenu";
import styles from "./AppHeader.module.css";

type Props = {
  name: string;
  email: string;
  /** Trips where you are an owner (created, or given the role); the rest are ones you are invited to. */
  ownedCount: number;
  sharedCount: number;
  signOut: () => Promise<void>;
};

/** Top bar: the logo (home) and the account menu. Theme and account settings live on /settings. */
export function AppHeader({ name, email, ownedCount, sharedCount, signOut }: Props) {
  return (
    <header className={styles.header} data-app-header data-print-hide>
      <Logo href="/" />
      <OfflineLabel className={styles.offline} />
      <AccountMenu name={name} email={email} ownedCount={ownedCount} sharedCount={sharedCount} signOut={signOut} />
    </header>
  );
}
