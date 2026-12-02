"use client";

import { useEffect, useRef } from "react";
import type { TripCoverDTO } from "@/shared/dto";
import { cx } from "@/lib/cx";
import styles from "./TripCover.module.css";

/**
 * DASH-8: a trip's cover at one of its two sizes. Its width and height attributes, and `--cover-ratio` for the CSS
 * that sizes it, reserve its shape before it loads. Decorative unless given `alt`.
 */
export function TripCover({
  cover,
  size,
  alt = "",
  className,
  onError,
}: {
  cover: TripCoverDTO;
  size: "small" | "full";
  alt?: string;
  className?: string;
  onError?: () => void;
}) {
  const src = size === "full" ? cover.full : cover.small;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  // If the image already failed before React hydrated (e.g. offline reload of cached SSR HTML),
  // the browser won't re-fire `onError`, so check `complete && naturalWidth === 0` on mount/src change.
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth === 0) {
      onErrorRef.current?.();
    }
  }, [src]);

  return (
    // eslint-disable-next-line @next/next/no-img-element -- a private image the app serves with the session; next/image would fetch it without one
    <img
      ref={imgRef}
      className={cx(styles.cover, className)}
      src={src}
      width={cover.width}
      height={cover.height}
      style={{ "--cover-ratio": cover.width / cover.height } as React.CSSProperties}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={onError}
    />
  );
}
