import styles from "./loading.module.css";

export default function NewTripLoading() {
  return (
    <div
      className={styles.wrap}
      role="status"
      data-page-loading
      aria-busy="true"
      aria-label="Loading new trip workspace"
    >
      <div className={styles.plan}>
        <div className={styles.titleBar} />
        <div className={styles.formCard} />
        <div className={styles.formCard} />
      </div>
      <div className={styles.chat} />
    </div>
  );
}
