import type { TripMemberSummaryDTO } from "@/shared/dto";

/** Shared "Paid by" options list for itinerary payments, quick booking confirm, and trip expenses. */
export function PaidByOptions({ members, value }: { members: readonly TripMemberSummaryDTO[]; value?: string | null }) {
  const hasFormerPayer = Boolean(value && !members.some((m) => m.id === value));
  return (
    <>
      <option value="">Unassigned</option>
      {hasFormerPayer ? <option value={value!}>Former member</option> : null}
      {members.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </>
  );
}

/** Pre-selects the current user as payer on shared trips when they are a member. */
export const defaultPaidByUser = (members: readonly TripMemberSummaryDTO[], currentUserId?: string): string =>
  members.length > 1 && currentUserId && members.some((m) => m.id === currentUserId) ? currentUserId : "";
