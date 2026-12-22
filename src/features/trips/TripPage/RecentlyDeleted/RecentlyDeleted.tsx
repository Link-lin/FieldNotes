import type { PlanItemDTO } from "@/shared/dto";
import { Button } from "@/components/ui/Button/Button";
import { Modal } from "@/components/ui/Modal/Modal";
import styles from "./RecentlyDeleted.module.css";

/** TRIP-8: events deleted this visit, restorable for 10 minutes even after the undo toast is gone. */
export function RecentlyDeleted({
  items,
  onRestore,
  onClose,
}: {
  items: PlanItemDTO[];
  onRestore: (item: PlanItemDTO) => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Recently deleted"
      subtitle="Restorable for 10 minutes"
      onClose={onClose}
      triggerSelector="[data-more]"
    >
      {(close) => (
        <ul className={styles.list}>
          {items.map((i) => (
            <li key={i.id}>
              <span>{i.title}</span>
              <Button
                variant="link"
                onClick={() => {
                  close();
                  onRestore(i);
                }}
                aria-label={`Restore ${i.title}`}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
