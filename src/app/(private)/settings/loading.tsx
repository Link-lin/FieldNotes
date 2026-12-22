import styles from "./loading.module.css";

export default function SettingsLoading() {
  return (
    <div className={styles.wrap} role="status" data-page-loading aria-busy="true" aria-label="Loading settings">
      <div className={styles.titleBar} />
      <div className={styles.card} />
      <div className={styles.card} />
    </div>
  );
}
