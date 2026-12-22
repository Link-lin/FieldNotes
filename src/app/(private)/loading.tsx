import styles from "./loading.module.css";

export default function DashboardLoading() {
  return (
    <div className={styles.wrap} role="status" data-page-loading aria-busy="true" aria-label="Loading atlas">
      <div className={styles.stage} />
      <div className={styles.panel}>
        <div className={styles.headBar} />
        <div className={styles.card} />
        <div className={styles.card} />
        <div className={styles.card} />
      </div>
    </div>
  );
}
