"use client";

import { useState } from "react";
import type { TripStatus } from "@/shared/time";
import { PlusIcon } from "@/components/ui/Icon/icons";
import { useOnline } from "@/lib/connection";
import styles from "./AskBar.module.css";

const SUGGESTIONS: Record<TripStatus, readonly string[]> = {
  ongoing: ["We're running an hour late", "Find dinner near our next stop", "It's raining, swap something"],
  upcoming: ["What still needs booking?", "Is any day too full?", "Suggest something for a free afternoon"],
  past: ["Summarize what we did", "What did this trip cost?", "Which places would be worth a second visit?"],
};

/**
 * TRIP-17: the one place to say what changed, floating at the foot of the trip page. With AI set up, sending opens
 * the AI Planner with the message already sent; without it, the bar searches the trip.
 */
export function AskBar({
  status,
  aiConfigured,
  onSend,
  onSearch,
  onAdd,
  onCommand,
  answer,
  onDismissAnswer,
}: {
  status: TripStatus;
  aiConfigured: boolean;
  /** An empty message just opens the AI Planner. */
  onSend: (message: string) => void;
  onSearch: (query: string) => void;
  onAdd: () => void;
  /** Answers a sentence the app understands by itself; false sends it on. */
  onCommand: (text: string) => boolean;
  answer: React.ReactNode;
  onDismissAnswer: () => void;
}) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const online = useOnline();
  // The planner needs the server; without it the bar still searches.
  const ai = aiConfigured && online;
  const label = ai ? "Ask anything, or say what changed" : "Search this trip";

  function send(message: string) {
    setText("");
    setFocused(false);
    if (message && onCommand(message)) return;
    if (ai) onSend(message);
    else onSearch(message);
  }

  return (
    <div
      className={styles.ask}
      data-ask-bar
      data-print-hide
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setFocused(false);
          onDismissAnswer();
        }
      }}
    >
      {answer}
      {ai && focused && !text && !answer ? (
        <ul className={styles.suggestions} aria-label="Suggestions">
          {SUGGESTIONS[status].map((suggestion) => (
            <li key={suggestion}>
              <button type="button" data-ask-suggestion onClick={() => send(suggestion)}>
                {suggestion}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className={styles.bar}
        onSubmit={(e) => {
          e.preventDefault();
          send(text.trim());
        }}
      >
        <button type="button" className={styles.add} aria-label="Add an event" data-ask-add onClick={onAdd}>
          <PlusIcon />
        </button>
        <input
          className={styles.input}
          type="text"
          value={text}
          maxLength={2000}
          autoComplete="off"
          enterKeyHint={ai ? "send" : "search"}
          aria-label={label}
          placeholder={label}
          data-ask-input
          onChange={(e) => {
            onDismissAnswer();
            setText(e.target.value);
            setFocused(true);
          }}
        />
        <button type="submit" className={styles.send} aria-label={ai ? "Send" : "Search"}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" />
          </svg>
        </button>
      </form>
    </div>
  );
}
