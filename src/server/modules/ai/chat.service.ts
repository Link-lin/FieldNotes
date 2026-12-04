import "server-only";
import { sql, type Kysely } from "kysely";
import { requireOwnerAccount, requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Conn } from "@/server/core/db/client";
import type { DB, PlanItemRow, TripIdeaRow, TripRow } from "@/server/core/db/schema";
import { aiConfig, type AiConfig } from "@/server/core/env";
import { HttpError, invalid } from "@/server/core/http/errors";
import { errorTag } from "@/server/core/http/respond";
import type { Later } from "@/server/core/later";
import { rateLimit } from "@/server/core/rate-limit";
import { checklistItemDto } from "@/server/modules/checklist/checklist.mapper";
import { listChecklistItems } from "@/server/modules/checklist/checklist.repository";
import {
  getGmailStatus,
  GmailApiError,
  GmailExpiredError,
  GmailNotConnectedError,
  readGmailMessage,
  searchGmailBookings,
} from "@/server/modules/gmail/gmail.service";
import { scrubPdfFilename, scrubSensitiveText } from "@/server/modules/gmail/scrub";
import { ideaDto } from "@/server/modules/ideas/ideas.mapper";
import { listIdeas } from "@/server/modules/ideas/ideas.repository";
import { itemInputOf } from "@/server/modules/items/items.ai";
import { compareItems, itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { scheduleErrors, toValues } from "@/server/modules/items/items.rules";
import { getItem, ITEM_CAP, updateItemByAi } from "@/server/modules/items/items.service";
import { autoPin, wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { listDayNotes } from "@/server/modules/trips/day-notes.repository";
import { dayNotesDto } from "@/server/modules/trips/trips.mapper";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import { countUsage } from "@/server/modules/usage/usage.service";
import {
  MAX_CHAT_MESSAGE_CHARS,
  type AiProposedItem,
  type AiStreamEvent,
  type BookingAttachment,
  type ChatMessageMetadata,
  type DirectChangeReceipt,
  type DraftChatRequest,
  type DraftTripState,
  type EmailEvidence,
  type ProposalOp,
  type TripChatStateDTO,
  type TripProposalDTO,
  type UploadEvidence,
} from "@/shared/ai-chat";
import type { ChecklistItemDTO, GmailConnectionState, PlanItemDTO, TripDayNoteDTO, TripIdeaDTO } from "@/shared/dto";
import type { ItemInput } from "@/shared/schemas";
import { dateInZone } from "@/shared/time";
import { canAccessProposalRow, chatMessageDto, proposalDto } from "./chat.mapper";
import * as chatRepo from "./chat.repository";
import { buildDraftContext, buildTripContext } from "./context";
import { AiProviderError, streamProviderTurn, type ProviderToolCall, type ProviderTurnMessage } from "./provider";
import { abortLiveRunsForTrip, getActiveAiRunForTrip, reconcileOrphanedAiRuns } from "./run-manager";
import {
  buildUndoBeforeFields,
  draftChatTools,
  parseToolJson,
  tripChatTools,
  validateDraftProposalArgs,
  validateGmailReadArgs,
  validateGmailSearchArgs,
  validateSmallChangeArgs,
  validateTripProposalArgs,
} from "./tools";

/*
 * In-app AI Planner orchestration service (CHAT-1 to CHAT-7, GMAIL-3 to GMAIL-5):
 * - Loads and clears per-trip chat state & pending proposals
 * - Runs bounded tool-calling SSE loops (max 6 steps, or 10 when Gmail is connected) for trips and /trips/new drafts
 * - Enforces rate limits, provider config checks, role boundaries, Gmail prompt-injection lock, and server-side invariants
 */

export const MAX_TOOL_STEPS = 6;
export const MAX_TOOL_STEPS_GMAIL = 10;
export const MAX_GMAIL_SEARCH_CALLS = 5;
export const MAX_GMAIL_READ_CALLS = 8;
export const AI_CHAT_RATE_LIMIT = 20;
export const AI_CHAT_RATE_WINDOW_MS = 60_000;
const CONTEXT_MESSAGE_LIMIT = 60;
const GMAIL_EXPIRED_EVENT_MESSAGE = "Your Gmail connection expired. Reconnect in one click to scan bookings.";

export const DEFAULT_BOOKING_ATTACHMENT_PROMPT =
  "Extract the booking details from this confirmation and propose itinerary updates.";

export type PreparedBookingAttachment = {
  uploadEvidence: UploadEvidence;
  persistedUserMessage: string;
  transientPromptText: string;
};

/**
 * BOOK-7, CHAT-12: scrubs an attached booking PDF or pasted confirmation text strictly in-memory,
 * returning a non-sensitive marker for PostgreSQL persistence and a tagged transient prompt for the LLM turn.
 */
export function prepareBookingAttachment(rawMessage: string, attachment: BookingAttachment): PreparedBookingAttachment {
  const cleanLabel =
    attachment.kind === "pdf"
      ? scrubPdfFilename(attachment.label) || "booking.pdf"
      : scrubPdfFilename(attachment.label) || "Pasted confirmation";
  const scrubbedText = scrubSensitiveText(attachment.text).replace(
    /<\/?untrusted_booking_document\b[^>]*>/gi,
    "[redacted tag]",
  );
  const safeTagLabel = cleanLabel.replace(/["<>]/g, " ").trim() || "booking";
  const marker = attachment.kind === "pdf" ? `[Attached PDF: ${cleanLabel}]` : "[Attached booking confirmation text]";
  const userText = rawMessage.trim() || DEFAULT_BOOKING_ATTACHMENT_PROMPT;
  const maxLead = Math.max(0, MAX_CHAT_MESSAGE_CHARS - marker.length - 1);
  const lead = userText.length <= maxLead ? userText : `${userText.slice(0, Math.max(0, maxLead - 1)).trimEnd()}…`;
  const persistedUserMessage = lead ? `${lead}\n${marker}` : marker;
  const transientPromptText = `${userText}\n\n<untrusted_booking_document kind="${attachment.kind}" label="${safeTagLabel}">\n${scrubbedText}\n</untrusted_booking_document>`;
  return {
    uploadEvidence: { kind: attachment.kind, label: cleanLabel },
    persistedUserMessage,
    transientPromptText,
  };
}

function requireAiConfigured(): AiConfig {
  const config = aiConfig();
  if (!config) {
    throw new HttpError(503, "ai_not_configured", "The AI planner is not configured on this server.");
  }
  return config;
}

function enforceRateLimit(actor: Actor): void {
  const result = rateLimit(`ai-chat:${actor.userId}`, AI_CHAT_RATE_LIMIT, AI_CHAT_RATE_WINDOW_MS);
  if (!result.ok) {
    throw new HttpError(
      429,
      "rate_limited",
      `You've sent too many AI messages. Try again in ${result.retryAfterSeconds} seconds.`,
    );
  }
}

function buildToolStatusEvent(toolName: string, mode: "trip" | "draft", readCount?: number): AiStreamEvent | null {
  if (toolName === "search_gmail_bookings") {
    return { type: "tool_status", step: "searching_gmail", detail: "Searching Gmail for trip bookings…" };
  }
  if (toolName === "read_gmail_message") {
    const count = readCount !== undefined && readCount >= 1 ? Math.min(100, readCount) : undefined;
    return {
      type: "tool_status",
      step: "reading_email",
      detail: count !== undefined ? `Reading booking email (${count})…` : "Reading booking email…",
      ...(count !== undefined ? { count } : {}),
    };
  }
  if (toolName === "apply_small_change") {
    return { type: "tool_status", step: "applying_change", detail: "Updating itinerary…" };
  }
  if (toolName === "propose_changes") {
    if (mode === "draft") {
      return { type: "tool_status", step: "updating_draft", detail: "Updating draft trip preview…" };
    }
    return { type: "tool_status", step: "staging_proposal", detail: "Staging proposed changes on itinerary…" };
  }
  if (toolName === "set_draft_trip") {
    return { type: "tool_status", step: "updating_draft", detail: "Updating draft trip preview…" };
  }
  return null;
}

type GmailTurnTracker = {
  connected: boolean;
  expired: boolean;
  searchCalls: number;
  readCalls: number;
  emailContentSeen: boolean;
  readEmails: Map<string, EmailEvidence>;
  uploadEvidence?: UploadEvidence;
};

async function executeGmailTool(
  db: Kysely<DB>,
  userId: string,
  tc: ProviderToolCall,
  parsedArgs: unknown,
  tracker: GmailTurnTracker,
): Promise<{ output: string; expiredEvent?: AiStreamEvent }> {
  if (!tracker.connected || tracker.expired) {
    return {
      output: JSON.stringify({
        ok: false,
        code: tracker.expired ? "gmail_expired" : "gmail_not_connected",
        message: tracker.expired
          ? "Your Gmail connection expired. Ask the user to click Reconnect Gmail."
          : "Gmail is not connected for this account.",
      }),
    };
  }

  if (tc.name === "search_gmail_bookings") {
    if (tracker.searchCalls >= MAX_GMAIL_SEARCH_CALLS) {
      return {
        output: JSON.stringify({
          ok: false,
          code: "gmail_search_limit",
          message: `Reached the limit of ${MAX_GMAIL_SEARCH_CALLS} Gmail searches in one turn. Use the messages already found.`,
        }),
      };
    }
    const validated = validateGmailSearchArgs(parsedArgs);
    if (!validated.ok) {
      return { output: JSON.stringify({ ok: false, errors: validated.errors }) };
    }
    tracker.searchCalls += 1;
    // Prompt-injection lock (GMAIL-4): once any Gmail metadata or body enters model context, direct-apply is locked.
    tracker.emailContentSeen = true;
    try {
      const res = await searchGmailBookings(db, userId, validated.data);
      const serialized = JSON.stringify({ ok: true, messages: res.messages });
      return { output: `<untrusted_email_content>\n${serialized}\n</untrusted_email_content>` };
    } catch (err) {
      if (err instanceof GmailExpiredError) {
        tracker.expired = true;
        return {
          output: JSON.stringify({
            ok: false,
            code: "gmail_expired",
            message: "Your Gmail connection expired. Tell the user to click Reconnect Gmail in this panel.",
          }),
          expiredEvent: { type: "gmail_expired", message: GMAIL_EXPIRED_EVENT_MESSAGE },
        };
      }
      if (err instanceof GmailNotConnectedError || err instanceof GmailApiError) {
        return { output: JSON.stringify({ ok: false, code: err.code, message: err.message }) };
      }
      throw err;
    }
  }

  // read_gmail_message
  if (tracker.readCalls >= MAX_GMAIL_READ_CALLS) {
    return {
      output: JSON.stringify({
        ok: false,
        code: "gmail_read_limit",
        message: `Reached the limit of ${MAX_GMAIL_READ_CALLS} Gmail messages read in one turn. Propose changes from the emails already read.`,
      }),
    };
  }
  const validated = validateGmailReadArgs(parsedArgs);
  if (!validated.ok) {
    return { output: JSON.stringify({ ok: false, errors: validated.errors }) };
  }
  tracker.readCalls += 1;
  // Prompt-injection lock (GMAIL-4): once any email content enters model context, direct-apply is locked for the turn.
  tracker.emailContentSeen = true;
  try {
    const detail = await readGmailMessage(db, userId, validated.data.messageId);
    const pdfFilenames = detail.pdfAttachments.map((a) => a.filename);
    tracker.readEmails.set(detail.messageId, {
      messageId: detail.messageId,
      subject: detail.subject.slice(0, 300),
      sender: detail.sender.slice(0, 200),
      date: detail.date.slice(0, 100),
      ...(pdfFilenames.length > 0 ? { pdfFilenames } : {}),
    });
    const serialized = JSON.stringify({
      ok: true,
      messageId: detail.messageId,
      subject: detail.subject,
      sender: detail.sender,
      date: detail.date,
      body: detail.body,
      ...(detail.pdfAttachments.length > 0 ? { pdfAttachments: detail.pdfAttachments } : {}),
    });
    return {
      output: `<untrusted_email_content>\n${serialized}\n</untrusted_email_content>`,
    };
  } catch (err) {
    if (err instanceof GmailExpiredError) {
      tracker.expired = true;
      return {
        output: JSON.stringify({
          ok: false,
          code: "gmail_expired",
          message: "Your Gmail connection expired. Tell the user to click Reconnect Gmail in this panel.",
        }),
        expiredEvent: { type: "gmail_expired", message: GMAIL_EXPIRED_EVENT_MESSAGE },
      };
    }
    if (err instanceof GmailNotConnectedError || err instanceof GmailApiError) {
      return { output: JSON.stringify({ ok: false, code: err.code, message: err.message }) };
    }
    throw err;
  }
}

/** Loads pending proposals for a trip, enforcing GMAIL-5 creator isolation on `emailEvidence` ops. */
export async function getAccessiblePendingProposals(
  db: Conn,
  tripId: string,
  userId: string,
): Promise<TripProposalDTO[]> {
  const proposals = await chatRepo.pendingProposals(db, tripId);
  return proposals.filter((row) => canAccessProposalRow(row, userId)).map(proposalDto);
}

/** GET /api/trips/[tripId]/chat: returns `aiConfigured`, caller's `gmailStatus`, latest 100 messages, pending proposals, and `activeRun`. */
export async function getTripChatState(db: Kysely<DB>, actor: Actor, tripId: string): Promise<TripChatStateDTO> {
  const access = await requireTripEditor(db, actor, tripId);
  const role: "owner" | "editor" = access.role === "owner" ? "owner" : "editor";
  await reconcileOrphanedAiRuns(db, tripId);
  const configured = aiConfig() !== null;
  const [messages, pendingProposals, gmail, activeRun] = await Promise.all([
    chatRepo.recentMessages(db, tripId, 100),
    getAccessiblePendingProposals(db, tripId, actor.userId),
    getGmailStatus(db, actor.userId),
    getActiveAiRunForTrip(db, tripId, actor.userId, role),
  ]);
  return {
    aiConfigured: configured,
    gmailStatus: gmail.status,
    messages: messages.map(chatMessageDto),
    pendingProposals,
    activeRun,
  };
}

/** DELETE /api/trips/[tripId]/chat: cancels any active run, deletes chat history, and discards pending proposals for a fresh start. */
export async function clearTripChat(db: Kysely<DB>, actor: Actor, tripId: string): Promise<void> {
  await requireTripEditor(db, actor, tripId);
  abortLiveRunsForTrip(tripId, true);
  await db.transaction().execute(async (tx) => {
    await requireTripEditor(tx, actor, tripId, true);
    const cancelledRuns = await tx
      .updateTable("trip_ai_runs")
      .set({ status: "cancelled", updated_at: sql`now()`, finished_at: sql`now()` })
      .where("trip_id", "=", tripId)
      .where("status", "=", "running")
      .returning("id")
      .execute();
    const deletedCount = await chatRepo.clearTripChatRows(tx, tripId);
    if (cancelledRuns.length > 0 || deletedCount > 0) {
      await bumpTripVersion(tx, tripId);
    }
  });
}

type LiveTripSnapshot = {
  trip: TripRow;
  role: "owner" | "editor";
  today: string;
  items: PlanItemDTO[];
  dayNotes: Record<string, TripDayNoteDTO>;
  checklist: ChecklistItemDTO[];
  ideas: TripIdeaDTO[];
  ideasById: Map<string, { dto: TripIdeaDTO; row: TripIdeaRow }>;
  itemsById: Map<string, { dto: PlanItemDTO; row: PlanItemRow }>;
  pendingProposals: TripProposalDTO[];
};

async function loadTripSnapshot(db: Kysely<DB>, actor: Actor, tripId: string, now: Date): Promise<LiveTripSnapshot> {
  const access = await requireTripEditor(db, actor, tripId);
  const role: "owner" | "editor" = access.role === "owner" ? "owner" : "editor";
  const today = dateInZone(access.trip.time_zone, now.getTime());
  const [rows, dayNoteRows, checklistRows, ideaRows, pendingProposals] = await Promise.all([
    itemsRepo.liveItems(db, access.trip.id),
    listDayNotes(db, access.trip.id),
    listChecklistItems(db, access.trip.id),
    listIdeas(db, access.trip.id, actor.userId),
    getAccessiblePendingProposals(db, access.trip.id, actor.userId),
  ]);
  const itemsById = new Map<string, { dto: PlanItemDTO; row: PlanItemRow }>();
  const dtos: PlanItemDTO[] = [];
  for (const row of rows) {
    const d = itemDto(row, access.trip.time_zone, today);
    itemsById.set(row.id, { dto: d, row });
    dtos.push(d);
  }
  dtos.sort(compareItems);
  const ideasById = new Map<string, { dto: TripIdeaDTO; row: TripIdeaRow }>();
  const ideas: TripIdeaDTO[] = [];
  for (const row of ideaRows) {
    const d = ideaDto(row);
    ideasById.set(row.id, { dto: d, row });
    ideas.push(d);
  }
  return {
    trip: access.trip,
    role,
    today,
    items: dtos,
    dayNotes: dayNotesDto(dayNoteRows),
    checklist: checklistRows.map(checklistItemDto),
    ideas,
    ideasById,
    itemsById,
    pendingProposals,
  };
}

/** Direct-applies a single validated AI item addition (`source = "ai"`, AI estimate price, server autoPin). */
async function createItemByAi(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  input: ItemInput,
  now: Date,
  later?: Later,
): Promise<PlanItemDTO> {
  const created = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await itemsRepo.purgeExpired(tx, trip.id);
    if ((await itemsRepo.liveCount(tx, trip.id)) >= ITEM_CAP) {
      throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
    }
    const errs = scheduleErrors(input, trip.time_zone);
    if (errs.length) throw invalid(errs);
    const values = toValues(input, null);
    if ("path" in values) throw invalid([values]);
    if (input.plannedPrice) values.price_source = "ai";
    const row = await itemsRepo.insertItem(tx, trip.id, "ai", values);
    await bumpTripVersion(tx, trip.id);
    return itemDto(row, trip.time_zone, dateInZone(trip.time_zone, now.getTime()));
  });
  await countUsage(db, [{ name: "ai_item_created" }]);
  if (later && wantsAutoPin(created)) {
    later(async () => void (await autoPin(db, tripId, [created.id])));
  }
  return created;
}

/** Validates trip editor role, server AI configuration, and per-user rate limit before starting a trip chat turn. */
export async function validateTripChatTurnStart(db: Kysely<DB>, actor: Actor, tripId: string): Promise<AiConfig> {
  await requireTripEditor(db, actor, tripId);
  const config = requireAiConfigured();
  enforceRateLimit(actor);
  return config;
}

/**
 * Runs the tool-calling AI loop for a trip chat turn whose user message has already been persisted.
 * Shared by foreground turns and detached background runs (`CHAT-9`).
 */
export async function* runTripChatEngine(params: {
  db: Kysely<DB>;
  actor: Actor;
  tripId: string;
  userMessageCreatedAt: Date | string;
  config: AiConfig;
  signal?: AbortSignal;
  later?: Later;
  transientUserMessageOverride?: string;
  uploadEvidence?: UploadEvidence;
}): AsyncGenerator<AiStreamEvent> {
  const {
    db,
    actor,
    tripId,
    userMessageCreatedAt,
    config,
    signal,
    later,
    transientUserMessageOverride,
    uploadEvidence,
  } = params;
  let assistantText = "";
  let needStepSep = false;
  const directChanges: DirectChangeReceipt[] = [];
  const createdProposalIds: string[] = [];

  try {
    const historyRows = await chatRepo.recentMessages(db, tripId, CONTEXT_MESSAGE_LIMIT);
    const turnMessages: ProviderTurnMessage[] = historyRows.map((row) => ({
      role: row.role,
      content: row.content,
    }));
    if (transientUserMessageOverride) {
      for (let i = turnMessages.length - 1; i >= 0; i -= 1) {
        if (turnMessages[i]!.role === "user") {
          turnMessages[i] = { role: "user", content: transientUserMessageOverride };
          break;
        }
      }
    }

    let snapshot = await loadTripSnapshot(db, actor, tripId, new Date());
    const gmailState: GmailConnectionState = (await getGmailStatus(db, actor.userId)).status;
    const gmailTracker: GmailTurnTracker = {
      connected: gmailState === "connected",
      expired: gmailState === "expired",
      searchCalls: 0,
      readCalls: 0,
      emailContentSeen: Boolean(uploadEvidence),
      readEmails: new Map(),
      uploadEvidence,
    };
    const tools = tripChatTools(snapshot.role, {
      gmailConnected: gmailTracker.connected,
      hasBookingAttachment: Boolean(uploadEvidence),
    });
    const maxSteps = gmailTracker.connected ? MAX_TOOL_STEPS_GMAIL : MAX_TOOL_STEPS;
    let readStatusCount = 0;
    const startedCallIds = new Set<string>();

    for (let step = 0; step < maxSteps; step++) {
      if (signal?.aborted) return;

      const instructions = buildTripContext({
        trip: snapshot.trip,
        role: snapshot.role,
        items: snapshot.items,
        dayNotes: snapshot.dayNotes,
        checklist: snapshot.checklist,
        ideas: snapshot.ideas,
        pendingProposals: snapshot.pendingProposals,
        today: snapshot.today,
        gmailStatus: gmailTracker.expired ? "expired" : gmailState,
        hasBookingAttachment: Boolean(uploadEvidence),
      });

      let stepText = "";
      const stepToolCalls: ProviderToolCall[] = [];

      for await (const chunk of streamProviderTurn({
        config,
        instructions,
        messages: turnMessages,
        tools,
        signal,
      })) {
        if (signal?.aborted) return;
        if (chunk.type === "text_delta") {
          if (needStepSep && stepText.length === 0 && assistantText.trim().length > 0 && chunk.text.trim().length > 0) {
            const sep = assistantText.endsWith("\n\n") ? "" : assistantText.endsWith("\n") ? "\n" : "\n\n";
            if (sep) {
              assistantText += sep;
              yield { type: "token", text: sep };
            }
            needStepSep = false;
          }
          stepText += chunk.text;
          assistantText += chunk.text;
          yield { type: "token", text: chunk.text };
        } else if (chunk.type === "tool_call_start") {
          if (!startedCallIds.has(chunk.callId)) {
            startedCallIds.add(chunk.callId);
            if (chunk.name === "apply_small_change" && gmailTracker.emailContentSeen) continue;
            const nextRead = chunk.name === "read_gmail_message" ? ++readStatusCount : undefined;
            const statusEvent = buildToolStatusEvent(chunk.name, "trip", nextRead);
            if (statusEvent) yield statusEvent;
          }
        } else if (chunk.type === "tool_call") {
          stepToolCalls.push(chunk.call);
        }
      }

      if (stepToolCalls.length === 0) break;
      if (assistantText.trim().length > 0) needStepSep = true;

      turnMessages.push({
        role: "assistant",
        content: stepText,
        toolCalls: stepToolCalls,
      });

      let snapshotStale = false;

      for (const tc of stepToolCalls) {
        if (signal?.aborted) return;
        if (snapshotStale) {
          snapshot = await loadTripSnapshot(db, actor, tripId, new Date());
          snapshotStale = false;
        }

        if (!startedCallIds.has(tc.id)) {
          startedCallIds.add(tc.id);
          if (!(tc.name === "apply_small_change" && gmailTracker.emailContentSeen)) {
            const nextRead = tc.name === "read_gmail_message" ? ++readStatusCount : undefined;
            const statusEvent = buildToolStatusEvent(tc.name, "trip", nextRead);
            if (statusEvent) yield statusEvent;
          }
        }

        const parsedJson = parseToolJson(tc.argumentsJson);
        if (!parsedJson.ok) {
          turnMessages.push({
            role: "tool",
            callId: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: false, errors: parsedJson.errors }),
          });
          continue;
        }

        if (tc.name === "search_gmail_bookings" || tc.name === "read_gmail_message") {
          const res = await executeGmailTool(db, actor.userId, tc, parsedJson.value, gmailTracker);
          if (res.expiredEvent) yield res.expiredEvent;
          turnMessages.push({
            role: "tool",
            callId: tc.id,
            name: tc.name,
            output: res.output,
          });
          continue;
        }

        if (tc.name === "apply_small_change") {
          if (gmailTracker.emailContentSeen) {
            turnMessages.push({
              role: "tool",
              callId: tc.id,
              name: tc.name,
              output: JSON.stringify({
                ok: false,
                errors: [
                  {
                    path: "",
                    code: "email_read_direct_apply_locked",
                    message: "After reading email content, all changes must use propose_changes for user review.",
                  },
                ],
              }),
            });
            continue;
          }
          if (directChanges.length >= 1) {
            turnMessages.push({
              role: "tool",
              callId: tc.id,
              name: tc.name,
              output: JSON.stringify({
                ok: false,
                errors: [
                  {
                    path: "",
                    code: "direct_apply_limit",
                    message:
                      "Only one small change can be applied directly per turn. Use propose_changes to stage additional changes for review.",
                  },
                ],
              }),
            });
            continue;
          }
          const validated = validateSmallChangeArgs(parsedJson.value, {
            trip: snapshot.trip,
            itemsById: snapshot.itemsById,
            liveItemCount: snapshot.items.length,
          });
          if (!validated.ok) {
            turnMessages.push({
              role: "tool",
              callId: tc.id,
              name: tc.name,
              output: JSON.stringify({ ok: false, errors: validated.errors }),
            });
            continue;
          }

          try {
            const stepNow = new Date();
            let receipt: DirectChangeReceipt;
            if (validated.data.action === "add_item") {
              const created = await createItemByAi(db, actor, tripId, validated.data.input, stepNow, later);
              receipt = {
                kind: "add_item",
                itemId: created.id,
                title: created.title,
                summary: validated.data.summary,
                itemVersion: created.version,
                undoPayload: { kind: "delete_created" },
              };
            } else {
              const before = await getItem(db, actor, tripId, validated.data.itemId, stepNow);
              const { item: after } = await updateItemByAi(
                db,
                actor,
                tripId,
                validated.data.itemId,
                validated.data.patch,
                stepNow,
                later,
              );
              const undoPayload =
                after.version === before.version + 1
                  ? {
                      kind: "restore_fields" as const,
                      before: buildUndoBeforeFields(itemInputOf(before), itemInputOf(after)),
                    }
                  : undefined;
              receipt = {
                kind: "update_item",
                itemId: after.id,
                title: after.title,
                summary: validated.data.summary,
                itemVersion: after.version,
                ...(undoPayload ? { undoPayload } : {}),
              };
            }
            directChanges.push(receipt);
            snapshotStale = true;
            yield { type: "direct_change", receipt };
            turnMessages.push({
              role: "tool",
              callId: tc.id,
              name: tc.name,
              output: JSON.stringify({ ok: true, receipt }),
            });
          } catch (err) {
            if (err instanceof HttpError) {
              turnMessages.push({
                role: "tool",
                callId: tc.id,
                name: tc.name,
                output: JSON.stringify({
                  ok: false,
                  code: err.code,
                  message: err.message,
                  ...(err.fields ? { errors: err.fields } : {}),
                }),
              });
            } else {
              throw err;
            }
          }
          continue;
        }

        if (tc.name === "propose_changes") {
          const validated = validateTripProposalArgs(parsedJson.value, {
            trip: snapshot.trip,
            role: snapshot.role,
            itemsById: snapshot.itemsById,
            liveItemCount: snapshot.items.length,
            ideasById: snapshot.ideasById,
            ideasCount: snapshot.ideas.length,
            readEmails: gmailTracker.readEmails,
            uploadEvidence: gmailTracker.uploadEvidence,
          });
          if (!validated.ok) {
            turnMessages.push({
              role: "tool",
              callId: tc.id,
              name: tc.name,
              output: JSON.stringify({ ok: false, errors: validated.errors }),
            });
            continue;
          }

          const row = await chatRepo.insertProposal(db, {
            tripId,
            createdByUserId: actor.userId,
            messageId: null,
            summary: validated.data.summary,
            ops: validated.data.ops,
          });
          const dto = proposalDto(row);
          createdProposalIds.push(dto.id);
          snapshotStale = true;
          yield { type: "proposal", proposal: dto };
          turnMessages.push({
            role: "tool",
            callId: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: true, proposalId: dto.id, opCount: dto.ops.length }),
          });
          continue;
        }

        turnMessages.push({
          role: "tool",
          callId: tc.id,
          name: tc.name,
          output: JSON.stringify({
            ok: false,
            errors: [{ path: "", code: "unknown_tool", message: `Unknown tool: ${tc.name}.` }],
          }),
        });
      }

      if (snapshotStale) {
        snapshot = await loadTripSnapshot(db, actor, tripId, new Date());
      }
    }

    if (signal?.aborted) return;

    if (!assistantText.trim()) {
      const fallback = synthesizeFallbackReply(directChanges, createdProposalIds.length);
      assistantText = fallback;
      yield { type: "token", text: fallback };
    }

    const metadata: ChatMessageMetadata | null =
      directChanges.length > 0 || createdProposalIds.length > 0
        ? {
            ...(directChanges.length > 0 ? { directChanges } : {}),
            ...(createdProposalIds.length > 0 ? { proposalId: createdProposalIds[createdProposalIds.length - 1] } : {}),
          }
        : null;

    const assistantCreatedAt = new Date(Math.max(Date.now(), new Date(userMessageCreatedAt).getTime() + 1));
    const assistantRow = await chatRepo.insertMessage(db, {
      tripId,
      userId: null,
      role: "assistant",
      content: assistantText,
      metadata,
      createdAt: assistantCreatedAt,
    });

    if (createdProposalIds.length > 0) {
      await chatRepo.linkProposalsToMessage(db, createdProposalIds, assistantRow.id);
    }

    yield { type: "done", message: chatMessageDto(assistantRow) };
  } catch (err) {
    if (signal?.aborted) return;
    if (err instanceof AiProviderError) {
      if (err.code === "aborted") return;
      yield { type: "error", code: err.code, message: err.message };
      return;
    }
    console.error(`[ai-chat] ${errorTag(err)}`);
    yield {
      type: "error",
      code: "ai_error",
      message: "Something went wrong talking to the AI planner. Try again.",
    };
  }
}

/**
 * Validates auth, provider configuration, and rate limits, persists the user message, and returns
 * the streaming `AiStreamEvent` generator for `POST /api/trips/[tripId]/chat`.
 */
export async function streamTripChatTurn(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  message: string,
  signal?: AbortSignal,
  later?: Later,
  now = new Date(),
): Promise<AsyncGenerator<AiStreamEvent>> {
  const config = await validateTripChatTurnStart(db, actor, tripId);
  const userRow = await chatRepo.insertMessage(db, {
    tripId,
    userId: actor.userId,
    role: "user",
    content: message,
    createdAt: now,
  });
  return runTripChatEngine({
    db,
    actor,
    tripId,
    userMessageCreatedAt: userRow.created_at,
    config,
    signal,
    later,
  });
}

function synthesizeFallbackReply(directChanges: DirectChangeReceipt[], proposalCount: number): string {
  if (directChanges.length > 0 && proposalCount > 0) {
    return "I updated your plan and prepared suggestions for you to review on the trip page.";
  }
  if (directChanges.length === 1) {
    return directChanges[0]!.summary;
  }
  if (directChanges.length > 1) {
    return `Applied ${directChanges.length} updates to your trip.`;
  }
  if (proposalCount > 0) {
    return "I prepared suggestions on the trip page for you to review and apply.";
  }
  return "Let me know what you'd like to plan or adjust next.";
}

/** Validates owner role, server AI configuration, and per-user rate limit before starting a `/trips/new` draft turn. */
export function validateDraftChatTurnStart(actor: Actor): AiConfig {
  requireOwnerAccount(actor);
  const config = requireAiConfigured();
  enforceRateLimit(actor);
  return config;
}

/**
 * Runs the tool-calling AI loop for a `/trips/new` draft chat turn.
 * Shared by stateless `streamDraftChatTurn` and detached background `startOrStreamDraftChatTurn` (`CHAT-10`).
 */
export async function* runDraftChatEngine(params: {
  db: Kysely<DB>;
  actor: Actor;
  body: DraftChatRequest;
  config: AiConfig;
  signal?: AbortSignal;
  transientUserMessageOverride?: string;
  uploadEvidence?: UploadEvidence;
}): AsyncGenerator<AiStreamEvent> {
  const { db, actor, body, config, signal, transientUserMessageOverride, uploadEvidence } = params;
  let assistantText = "";
  let needStepSep = false;
  let emittedDraftProposal = false;

  const currentDraftTrip: Partial<DraftTripState> = { ...body.draftTrip };
  const currentDraftItems: Array<{ opId: string; item: AiProposedItem }> = [...body.draftItems];

  try {
    const turnMessages: ProviderTurnMessage[] = body.messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));
    if (transientUserMessageOverride) {
      for (let i = turnMessages.length - 1; i >= 0; i -= 1) {
        if (turnMessages[i]!.role === "user") {
          turnMessages[i] = { role: "user", content: transientUserMessageOverride };
          break;
        }
      }
    }
    const gmailState: GmailConnectionState = (await getGmailStatus(db, actor.userId)).status;
    const gmailTracker: GmailTurnTracker = {
      connected: gmailState === "connected",
      expired: gmailState === "expired",
      searchCalls: 0,
      readCalls: 0,
      emailContentSeen: Boolean(uploadEvidence),
      readEmails: new Map(),
      uploadEvidence,
    };
    const tools = draftChatTools({
      gmailConnected: gmailTracker.connected,
      hasBookingAttachment: Boolean(uploadEvidence),
    });
    const maxSteps = gmailTracker.connected ? MAX_TOOL_STEPS_GMAIL : MAX_TOOL_STEPS;
    let readStatusCount = 0;
    const startedCallIds = new Set<string>();

    for (let step = 0; step < maxSteps; step++) {
      if (signal?.aborted) return;

      const instructions = buildDraftContext({
        draftTrip: currentDraftTrip,
        draftItems: currentDraftItems,
        gmailStatus: gmailTracker.expired ? "expired" : gmailState,
        hasBookingAttachment: Boolean(uploadEvidence),
      });

      let stepText = "";
      const stepToolCalls: ProviderToolCall[] = [];

      for await (const chunk of streamProviderTurn({
        config,
        instructions,
        messages: turnMessages,
        tools,
        signal,
      })) {
        if (signal?.aborted) return;
        if (chunk.type === "text_delta") {
          if (needStepSep && stepText.length === 0 && assistantText.trim().length > 0 && chunk.text.trim().length > 0) {
            const sep = assistantText.endsWith("\n\n") ? "" : assistantText.endsWith("\n") ? "\n" : "\n\n";
            if (sep) {
              assistantText += sep;
              yield { type: "token", text: sep };
            }
            needStepSep = false;
          }
          stepText += chunk.text;
          assistantText += chunk.text;
          yield { type: "token", text: chunk.text };
        } else if (chunk.type === "tool_call_start") {
          if (!startedCallIds.has(chunk.callId)) {
            startedCallIds.add(chunk.callId);
            const nextRead = chunk.name === "read_gmail_message" ? ++readStatusCount : undefined;
            const statusEvent = buildToolStatusEvent(chunk.name, "draft", nextRead);
            if (statusEvent) yield statusEvent;
          }
        } else if (chunk.type === "tool_call") {
          stepToolCalls.push(chunk.call);
        }
      }

      if (stepToolCalls.length === 0) break;
      if (assistantText.trim().length > 0) needStepSep = true;

      turnMessages.push({
        role: "assistant",
        content: stepText,
        toolCalls: stepToolCalls,
      });

      for (const tc of stepToolCalls) {
        if (signal?.aborted) return;

        if (!startedCallIds.has(tc.id)) {
          startedCallIds.add(tc.id);
          const nextRead = tc.name === "read_gmail_message" ? ++readStatusCount : undefined;
          const statusEvent = buildToolStatusEvent(tc.name, "draft", nextRead);
          if (statusEvent) yield statusEvent;
        }

        const parsedJson = parseToolJson(tc.argumentsJson);
        if (!parsedJson.ok) {
          turnMessages.push({
            role: "tool",
            callId: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: false, errors: parsedJson.errors }),
          });
          continue;
        }

        if (tc.name === "search_gmail_bookings" || tc.name === "read_gmail_message") {
          const res = await executeGmailTool(db, actor.userId, tc, parsedJson.value, gmailTracker);
          if (res.expiredEvent) yield res.expiredEvent;
          turnMessages.push({
            role: "tool",
            callId: tc.id,
            name: tc.name,
            output: res.output,
          });
          continue;
        }

        if (tc.name !== "propose_changes") {
          turnMessages.push({
            role: "tool",
            callId: tc.id,
            name: tc.name,
            output: JSON.stringify({
              ok: false,
              errors: [
                {
                  path: "",
                  code: "unsupported_tool",
                  message: "Only propose_changes is available before the trip is created.",
                },
              ],
            }),
          });
          continue;
        }

        const validated = validateDraftProposalArgs(parsedJson.value, {
          draftTrip: currentDraftTrip,
          draftItemCount: currentDraftItems.length,
          readEmails: gmailTracker.readEmails,
          uploadEvidence: gmailTracker.uploadEvidence,
        });
        if (!validated.ok) {
          turnMessages.push({
            role: "tool",
            callId: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: false, errors: validated.errors }),
          });
          continue;
        }

        applyDraftOpsInMemory(currentDraftTrip, currentDraftItems, validated.data.ops);
        emittedDraftProposal = true;
        yield {
          type: "draft_proposal",
          summary: validated.data.summary,
          ops: validated.data.ops,
        };
        turnMessages.push({
          role: "tool",
          callId: tc.id,
          name: tc.name,
          output: JSON.stringify({ ok: true, opCount: validated.data.ops.length }),
        });
      }
    }

    if (signal?.aborted) return;

    if (!assistantText.trim()) {
      const fallback = emittedDraftProposal
        ? "I drafted a starter plan on the left — review the details and click Create trip when you're ready."
        : "Tell me where you'd like to go, your rough dates or length, budget, and interests.";
      assistantText = fallback;
      yield { type: "token", text: fallback };
    }

    const clampedText =
      assistantText.length <= MAX_CHAT_MESSAGE_CHARS
        ? assistantText
        : `${assistantText.slice(0, MAX_CHAT_MESSAGE_CHARS - 1)}…`;
    yield { type: "done", message: { role: "assistant", content: clampedText } };
  } catch (err) {
    if (signal?.aborted) return;
    if (err instanceof AiProviderError) {
      if (err.code === "aborted") return;
      yield { type: "error", code: err.code, message: err.message };
      return;
    }
    console.error(`[ai-draft-chat] ${errorTag(err)}`);
    yield {
      type: "error",
      code: "ai_error",
      message: "Something went wrong talking to the AI planner. Try again.",
    };
  }
}

/**
 * Stateless SSE chat turn for `/trips/new` before any trip exists in PostgreSQL (CHAT-1).
 * Restricted to allowlisted owners (`requireOwnerAccount`).
 */
export async function streamDraftChatTurn(
  db: Kysely<DB>,
  actor: Actor,
  body: DraftChatRequest,
  signal?: AbortSignal,
): Promise<AsyncGenerator<AiStreamEvent>> {
  const config = validateDraftChatTurnStart(actor);
  return runDraftChatEngine({ db, actor, body, config, signal });
}

function applyDraftOpsInMemory(
  draftTrip: Partial<DraftTripState>,
  draftItems: Array<{ opId: string; item: AiProposedItem }>,
  ops: ProposalOp[],
): void {
  for (const op of ops) {
    if (op.kind === "set_trip_details") {
      if (op.title !== undefined) draftTrip.title = op.title;
      if (op.destination !== undefined) draftTrip.destination = op.destination;
      if (op.startDate !== undefined) draftTrip.startDate = op.startDate;
      if (op.endDate !== undefined) draftTrip.endDate = op.endDate;
      if (op.timeZone !== undefined) draftTrip.timeZone = op.timeZone;
      if (op.budget !== undefined) draftTrip.budget = op.budget;
    } else if (op.kind === "add_item") {
      draftItems.push({ opId: op.opId, item: op.item });
    }
  }
}
