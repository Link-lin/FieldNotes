"use client";

import { useState } from "react";
import type { PlanItemDTO, TripDetailDTO, TripIdeaDTO } from "@/shared/dto";
import { useToast } from "@/components/ui/Toast/Toast";
import { cx } from "@/lib/cx";
import { newDeviceId } from "@/lib/device-id";
import { plural } from "@/lib/format";
import { outbox } from "@/lib/outbox-client";
import { km } from "../TripPage/MapPanel/StopList/StopList";
import { storyLine, tripStory } from "./story";
import styles from "./SkyCard.module.css";

/** TRIP-19: once the trip is over, the sky card tells how it went. */
export function TripStoryCard({
  trip,
  items,
  ideas,
  canEdit,
}: {
  trip: TripDetailDTO["trip"];
  items: PlanItemDTO[];
  ideas: readonly TripIdeaDTO[];
  canEdit: boolean;
}) {
  const toast = useToast();
  // Held here as well, so a second tap before the idea appears saves nothing twice.
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const story = tripStory(trip, items);
  if (!story) return null;
  const saved = new Set(ideas.map((i) => i.title));

  async function save(item: PlanItemDTO) {
    setSaving((now) => new Set(now).add(item.id));
    const idea = {
      id: newDeviceId(),
      type: item.type === "flight" ? ("other" as const) : item.type,
      title: item.title,
      location: item.location,
      notes: item.notes,
      links: item.links,
      estimatedPrice: item.plannedPrice && { amount: item.plannedPrice.amount, currency: item.plannedPrice.currency },
    };
    await outbox.add({
      tripId: trip.id,
      tripTitle: trip.title,
      label: `Save idea "${item.title}"`,
      change: { kind: "addIdea", idea },
    });
    // It is among the ideas now; if the server refuses it, the button works again.
    setSaving((now) => new Set([...now].filter((id) => id !== item.id)));
    toast({ message: `Saved "${item.title}" to Ideas.`, quiet: true });
  }

  return (
    <section className={styles.card} data-phase="dusk" data-trip-story aria-label="The trip you took" data-print-hide>
      <h2 className={cx(styles.title, styles.story)}>{storyLine(story)}</h2>
      <p className={styles.when}>
        {plural(story.days, "day")}
        {story.places ? ` · ${plural(story.places, "place")}` : ""}
        {story.km >= 0.1 ? ` · ${km(story.km)} between them` : ""}
      </p>
      {story.skipped.length ? (
        <div className={styles.skipped}>
          <h3>What you skipped</h3>
          <ul className={styles.result}>
            {story.skipped.map((item) => (
              <li key={item.id} data-story-skipped={item.id}>
                <span>{item.title}</span>
                {saved.has(item.title) ? (
                  <span className={styles.kept}>In your ideas</span>
                ) : canEdit ? (
                  <button
                    type="button"
                    className={styles.button}
                    disabled={saving.has(item.id)}
                    aria-label={`Save "${item.title}" as an idea`}
                    onClick={() => void save(item)}
                  >
                    Save as an idea
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
