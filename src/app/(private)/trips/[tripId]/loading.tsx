import styles from "./loading.module.css";

export default function TripLoading() {
  return (
    <div className={styles.wrap} role="status" data-page-loading aria-busy="true" aria-label="Loading trip">
      <div className={styles.hero}>
        <div className={styles.titleBar} />
        <div className={styles.metaBar} />
      </div>
      <div className={styles.navBar} />
      <div className={styles.grid}>
        <div className={styles.main}>
          <div className={styles.dayCard} />
          <div className={styles.dayCard} />
        </div>
        <div className={styles.mapCard} />
      </div>
    </div>
  );
}
