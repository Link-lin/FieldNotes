const CHECK_IN = /^check(?:\s+|-)?in\b(?:\s+to\b)?\s*(?::\s*)?/i;

/** A stay is often titled by what you do there ("Check in: Hotel"); where it names the place, drop that. */
export const stayName = (title: string) => title.replace(CHECK_IN, "").trim() || title;
