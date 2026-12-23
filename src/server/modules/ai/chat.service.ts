import "server-only";
import type { Kysely } from "kysely";
import { requireOwnerAccount, requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Conn } from "@/server/core/db/client";
import type { DB } from "@/server/core/db/schema";
import { aiConfig, type AiConfig } from "@/server/core/env";
import { HttpError, invalid } from "@/server/core/http/errors";
import { errorTag } from "@/server/core/http/respond";
import type { Later } from "@/server/core/later";
import { rateLimit } from "@/server/core/rate-limit";
import { checklistItemDto } from "@/server/modules/checklist/checklist.mapper";
import { listChecklistItems } from "@/server/modules/checklist/checklist.repository";
import * as gmailSvc from "@/server/modules/gmail/gmail.service";
import { scrubPdfFilename, scrubSensitiveText } from "@/server/modules/gmail/scrub";
import { ideaDto } from "@/server/modules/ideas/ideas.mapper";
import { listIdeas } from "@/server/modules/ideas/ideas.repository";
import { itemInputOf } from "@/server/modules/items/items.ai";
import { compareItems, itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { validateItemValues } from "@/server/modules/items/items.rules";
import { getItem, ITEM_CAP, updateItemByAi } from "@/server/modules/items/items.service";
import { lookUpPlaces, wantsLookup } from "@/server/modules/places/lookups.service";
import { listDayNotes } from "@/server/modules/trips/day-notes.repository";
import { listExchangeRates } from "@/server/modules/trips/exchange-rates.repository";
import { listingsFor } from "@/server/modules/places/hours.service";
import { listLiveExpenses } from "@/server/modules/trips/expenses.repository";
import { expenseDto } from "@/server/modules/trips/expenses.service";
import { dayNotesDto, exchangeRateDto, paidTotalsOf, plannedTotalsOf } from "@/server/modules/trips/trips.mapper";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import { countUsage } from "@/server/modules/usage/usage.service";
import * as ai from "@/shared/ai-chat";
import type { GmailConnectionState } from "@/shared/dto";
import type { ItemInput } from "@/shared/schemas";
import { dateInZone } from "@/shared/time";
import { canAccessProposalRow, chatMessageDto, parseProposalOps, proposalDto } from "./chat.mapper";
import * as chatRepo from "./chat.repository";
import { buildDraftContext, buildTripContext } from "./context";
import { forecastSoon } from "@/server/modules/weather/forecast.service";
import * as provider from "./provider";
import { abortLiveRunsForTrip, cancelTripRunsTx, getActiveAiRunForTrip, reconcileOrphanedAiRuns } from "./run-manager";
import * as tools from "./tools";

type Db = Kysely<DB>;
export const [MAX_TOOL_STEPS, MAX_TOOL_STEPS_GMAIL, MAX_GMAIL_SEARCH_CALLS, MAX_GMAIL_READ_CALLS] = [6, 10, 5, 8];
export const [AI_CHAT_RATE_LIMIT, AI_CHAT_RATE_WINDOW_MS] = [20, 60_000];
const [CONTEXT_MESSAGE_LIMIT, GMAIL_EXPIRED_EVENT_MESSAGE] = [
  60,
  "Your Gmail connection expired. Reconnect in one click to scan bookings.",
];
export const DEFAULT_BOOKING_ATTACHMENT_PROMPT =
  "Extract the booking details from this confirmation and propose itinerary updates.";
export type PreparedBookingAttachment = {
  uploadEvidence: ai.UploadEvidence;
  persistedUserMessage: string;
  transientPromptText: string;
};

/** BOOK-7, CHAT-12: scrubs an attached booking PDF or pasted confirmation text strictly in-memory. */
export function prepareBookingAttachment(
  rawMessage: string,
  attachment: ai.BookingAttachment,
): PreparedBookingAttachment {
  const cleanLabel =
    scrubPdfFilename(attachment.label) || (attachment.kind === "pdf" ? "booking.pdf" : "Pasted confirmation");
  const scrubbedText = scrubSensitiveText(attachment.text).replace(
    /<\/?untrusted_booking_document\b[^>]*>/gi,
    "[redacted tag]",
  );
  const marker = attachment.kind === "pdf" ? `[Attached PDF: ${cleanLabel}]` : "[Attached booking confirmation text]";
  const userText = rawMessage.trim() || DEFAULT_BOOKING_ATTACHMENT_PROMPT;
  const maxLead = Math.max(0, ai.MAX_CHAT_MESSAGE_CHARS - marker.length - 1);
  const lead = userText.length <= maxLead ? userText : `${userText.slice(0, Math.max(0, maxLead - 1)).trimEnd()}…`;
  const tagLabel = cleanLabel.replace(/["<>]/g, " ").trim() || "booking";
  return {
    uploadEvidence: { kind: attachment.kind, label: cleanLabel },
    persistedUserMessage: lead ? `${lead}\n${marker}` : marker,
    transientPromptText: `${userText}\n\n<untrusted_booking_document kind="${attachment.kind}" label="${tagLabel}">\n${scrubbedText}\n</untrusted_booking_document>`,
  };
}

function requireAiTurnConfig(actor: Actor): AiConfig {
  const config = aiConfig();
  if (!config) throw new HttpError(503, "ai_not_configured", "The AI planner is not configured on this server.");
  const res = rateLimit(`ai-chat:${actor.userId}`, AI_CHAT_RATE_LIMIT, AI_CHAT_RATE_WINDOW_MS);
  if (!res.ok)
    throw new HttpError(
      429,
      "rate_limited",
      `You've sent too many AI messages. Try again in ${res.retryAfterSeconds} seconds.`,
    );
  return config;
}

const jsonOut = (p: Record<string, unknown>) => JSON.stringify(p);
const errFieldsOut = (errors: unknown) => jsonOut({ ok: false, errors });
const errRes = (code: string, message: string) => ({ output: jsonOut({ ok: false, code, message }) });
const fieldsRes = (errors: unknown) => ({ output: errFieldsOut(errors) });
const wrapUntrustedEmail = (p: Record<string, unknown>) =>
  `<untrusted_email_content>\n${jsonOut(p)}\n</untrusted_email_content>`;
const MSG = {
  gmailExpired: "Your Gmail connection expired. Ask the user to click Reconnect Gmail.",
  gmailDisconnected: "Gmail is not connected for this account.",
  gmailSearchLimit: `Reached the limit of ${MAX_GMAIL_SEARCH_CALLS} Gmail searches in one turn. Use the messages already found.`,
  gmailReadLimit: `Reached the limit of ${MAX_GMAIL_READ_CALLS} Gmail messages read in one turn. Propose changes from the emails already read.`,
  gmailReadErr: "Your Gmail connection expired. Tell the user to click Reconnect Gmail in this panel.",
  directEmailLocked: "After reading email content, all changes must use propose_changes for user review.",
  directLimit:
    "Only one small change can be applied directly per turn. Use propose_changes to stage additional changes for review.",
};

function buildToolStatusEvent(toolName: string, mode: "trip" | "draft", readCount?: number): ai.AiStreamEvent | null {
  if (toolName === "read_gmail_message") {
    const count = readCount && readCount >= 1 ? Math.min(100, readCount) : undefined;
    const detail = count ? `Reading booking email (${count})…` : "Reading booking email…";
    return { type: "tool_status", step: "reading_email", detail, ...(count ? { count } : {}) };
  }
  const prop: [ai.ToolStatusStep, string] =
    mode === "draft"
      ? ["updating_draft", "Updating draft trip preview…"]
      : ["staging_proposal", "Staging proposed changes on itinerary…"];
  const hit = (
    {
      propose_changes: prop,
      search_gmail_bookings: ["searching_gmail", "Searching Gmail for trip bookings…"],
      apply_small_change: ["applying_change", "Updating itinerary…"],
      set_draft_trip: ["updating_draft", "Updating draft trip preview…"],
    } as Record<string, [ai.ToolStatusStep, string]>
  )[toolName];
  return hit ? { type: "tool_status", step: hit[0], detail: hit[1] } : null;
}

type GmailTracker = {
  state: GmailConnectionState;
  connected: boolean;
  expired: boolean;
  searchCalls: number;
  readCalls: number;
  emailContentSeen: boolean;
  readEmails: Map<string, ai.EmailEvidence>;
  uploadEvidence?: ai.UploadEvidence;
};

async function executeGmailTool(
  db: Db,
  userId: string,
  tc: provider.ProviderToolCall,
  parsedArgs: unknown,
  tracker: GmailTracker,
) {
  if (!tracker.connected || tracker.expired)
    return errRes(
      tracker.expired ? "gmail_expired" : "gmail_not_connected",
      tracker.expired ? MSG.gmailExpired : MSG.gmailDisconnected,
    );
  const isSearch = tc.name === "search_gmail_bookings";
  if (isSearch && tracker.searchCalls >= MAX_GMAIL_SEARCH_CALLS)
    return errRes("gmail_search_limit", MSG.gmailSearchLimit);
  if (!isSearch && tracker.readCalls >= MAX_GMAIL_READ_CALLS) return errRes("gmail_read_limit", MSG.gmailReadLimit);
  const validated = isSearch ? tools.validateGmailSearchArgs(parsedArgs) : tools.validateGmailReadArgs(parsedArgs);
  if (!validated.ok) return fieldsRes(validated.errors);
  if (isSearch) tracker.searchCalls += 1;
  else tracker.readCalls += 1;
  tracker.emailContentSeen = true;

  try {
    if (isSearch) {
      const res = await gmailSvc.searchGmailBookings(
        db,
        userId,
        validated.data as { query: string; maxResults?: number },
      );
      return { output: wrapUntrustedEmail({ ok: true, messages: res.messages }) };
    }
    const { messageId, subject, sender, date, body, pdfAttachments } = await gmailSvc.readGmailMessage(
      db,
      userId,
      (validated.data as { messageId: string }).messageId,
    );
    const pdfs = pdfAttachments.map((a) => a.filename);
    const meta = { messageId, subject: subject.slice(0, 300), sender: sender.slice(0, 200), date: date.slice(0, 100) };
    tracker.readEmails.set(messageId, pdfs.length ? { ...meta, pdfFilenames: pdfs } : meta);
    const extra = pdfAttachments.length ? { pdfAttachments } : {};
    return { output: wrapUntrustedEmail({ ok: true, messageId, subject, sender, date, body, ...extra }) };
  } catch (err) {
    if (err instanceof gmailSvc.GmailExpiredError) {
      tracker.expired = true;
      return {
        ...errRes("gmail_expired", MSG.gmailReadErr),
        expiredEvent: { type: "gmail_expired" as const, message: GMAIL_EXPIRED_EVENT_MESSAGE },
      };
    }
    if (err instanceof gmailSvc.GmailNotConnectedError || err instanceof gmailSvc.GmailApiError)
      return errRes(err.code, err.message);
    throw err;
  }
}

const editRole = (r: string): "owner" | "editor" => (r === "owner" ? "owner" : "editor");

export const getAccessiblePendingProposals = (db: Conn, tripId: string, uid: string): Promise<ai.TripProposalDTO[]> =>
  chatRepo.pendingProposals(db, tripId).then((rs) => rs.filter((r) => canAccessProposalRow(r, uid)).map(proposalDto));

export async function getTripChatState(db: Db, actor: Actor, tripId: string): Promise<ai.TripChatStateDTO> {
  const access = await requireTripEditor(db, actor, tripId);
  await reconcileOrphanedAiRuns(db, tripId);
  const [messageRows, pendingProposals, gmail, activeRun] = await Promise.all([
    chatRepo.recentMessages(db, tripId, 100),
    getAccessiblePendingProposals(db, tripId, actor.userId),
    gmailSvc.getGmailStatus(db, actor.userId),
    getActiveAiRunForTrip(db, tripId, actor.userId, editRole(access.role)),
  ]);
  const messages = messageRows.map(chatMessageDto);
  const msgProposalIds = [
    ...new Set(messages.map((m) => m.metadata?.proposalId).filter((id): id is string => Boolean(id))),
  ];
  const proposalRows = msgProposalIds.length ? await chatRepo.listProposalsByIds(db, tripId, msgProposalIds) : [];
  const proposalSummaries: Record<string, ai.ProposalSummaryDTO> = {};
  for (const row of proposalRows) {
    if (!canAccessProposalRow(row, actor.userId)) continue;
    const dto = proposalDto(row);
    const { previewTitles, totalCount } = ai.proposalPreviewTitles(dto.ops);
    proposalSummaries[dto.id] = { status: dto.status, summary: dto.summary, previewTitles, totalCount };
  }
  return {
    aiConfigured: aiConfig() !== null,
    gmailStatus: gmail.status,
    messages,
    pendingProposals,
    ...(Object.keys(proposalSummaries).length ? { proposalSummaries } : {}),
    activeRun,
  };
}

export async function clearTripChat(db: Db, actor: Actor, tripId: string): Promise<void> {
  await requireTripEditor(db, actor, tripId);
  abortLiveRunsForTrip(tripId, true);
  await db.transaction().execute(async (tx) => {
    await requireTripEditor(tx, actor, tripId, true);
    const cancelled = await cancelTripRunsTx(tx, tripId);
    if ((await chatRepo.clearTripChatRows(tx, tripId)) > 0 || cancelled > 0) await bumpTripVersion(tx, tripId);
  });
}

type LiveTripSnapshot = Awaited<ReturnType<typeof loadTripSnapshot>>;

async function loadTripSnapshot(db: Db, actor: Actor, tripId: string, now: Date) {
  const { trip, role } = await requireTripEditor(db, actor, tripId);
  const today = dateInZone(trip.time_zone, now.getTime());
  const [rows, dayNoteRows, checklistRows, ideaRows, expenseRows, rateRows, pendingProposals] = await Promise.all([
    itemsRepo.liveItems(db, trip.id),
    listDayNotes(db, trip.id),
    listChecklistItems(db, trip.id),
    listIdeas(db, trip.id, actor.userId),
    listLiveExpenses(db, trip.id),
    listExchangeRates(db, trip.id),
    getAccessiblePendingProposals(db, trip.id, actor.userId),
  ]);
  const itemsById = new Map(rows.map((row) => [row.id, { dto: itemDto(row, trip.time_zone, today), row }]));
  const ideasById = new Map(ideaRows.map((row) => [row.id, { dto: ideaDto(row), row }]));
  const items = [...itemsById.values()].map((x) => x.dto).sort(compareItems);
  const expenses = expenseRows.map(expenseDto);
  const span = { startDate: trip.start_date, endDate: trip.end_date };
  return {
    openingHours: await listingsFor(db, items, span, today, now),
    trip,
    role: editRole(role),
    today,
    nowMs: now.getTime(),
    items,
    dayNotes: dayNotesDto(dayNoteRows),
    checklist: checklistRows.map(checklistItemDto),
    ideas: [...ideasById.values()].map((x) => x.dto),
    expenses,
    plannedTotals: plannedTotalsOf(items),
    paidTotals: paidTotalsOf(items, expenses),
    exchangeRates: rateRows.map(exchangeRateDto),
    ideasById,
    itemsById,
    pendingProposals,
  };
}

async function createItemByAi(db: Db, actor: Actor, tripId: string, input: ItemInput, now: Date, later?: Later) {
  const created = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await itemsRepo.purgeExpired(tx, trip.id);
    if ((await itemsRepo.liveCount(tx, trip.id)) >= ITEM_CAP)
      throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
    const res = validateItemValues(input, trip.time_zone);
    if (!res.ok) throw invalid(res.errors);
    if (input.plannedPrice) res.values.price_source = "ai";
    const row = await itemsRepo.insertItem(tx, trip.id, "ai", res.values);
    await bumpTripVersion(tx, trip.id);
    return itemDto(row, trip.time_zone, dateInZone(trip.time_zone, now.getTime()));
  });
  await countUsage(db, [{ name: "ai_item_created" }]);
  if (later && wantsLookup(created)) later(() => lookUpPlaces(db, tripId, [created.id]));
  return created;
}

export const validateTripChatTurnStart = async (db: Db, actor: Actor, tripId: string): Promise<AiConfig> => (
  await requireTripEditor(db, actor, tripId),
  requireAiTurnConfig(actor)
);

export function replaceLastUserMessage<T extends { role: "user" | "assistant"; content: string }>(
  msgs: readonly T[],
  content?: string,
): T[] {
  const out = [...msgs];
  if (content)
    for (let i = out.length - 1; i >= 0; i -= 1)
      if (out[i]!.role === "user") return ((out[i] = { ...out[i]!, content }), out);
  return out;
}
const toTurnMessages = (msgs: ReadonlyArray<{ role: "user" | "assistant"; content: string }>, override?: string) =>
  replaceLastUserMessage(msgs, override).map((m) => ({ role: m.role, content: m.content }));

type TurnEnvelopeOpts = {
  db: Db;
  userId: string;
  config: AiConfig;
  mode: "trip" | "draft";
  logTag: string;
  uploadEvidence?: ai.UploadEvidence;
  turnMessages: provider.ProviderTurnMessage[];
  toolsList: (tracker: GmailTracker) => provider.ProviderToolDefinition[];
  buildInstructions: (gmailStatus: GmailConnectionState) => string;
  refresh?: () => Promise<void>;
  onDomainTool: (
    tc: provider.ProviderToolCall,
    val: unknown,
    g: GmailTracker,
  ) => AsyncGenerator<ai.AiStreamEvent, { output: string }>;
  signal?: AbortSignal;
  defaultReply: () => string;
  onFinalText: (text: string) => AsyncGenerator<ai.AiStreamEvent>;
};

async function* runAiTurnEnvelope(opts: TurnEnvelopeOpts): AsyncGenerator<ai.AiStreamEvent> {
  const { db, userId, config, mode, logTag, turnMessages, signal } = opts;
  try {
    const state = (await gmailSvc.getGmailStatus(db, userId)).status;
    const tracker: GmailTracker = {
      state,
      connected: state === "connected",
      expired: state === "expired",
      searchCalls: 0,
      readCalls: 0,
      emailContentSeen: Boolean(opts.uploadEvidence),
      readEmails: new Map(),
      uploadEvidence: opts.uploadEvidence,
    };
    const toolsList = opts.toolsList(tracker);
    const maxSteps = tracker.connected ? MAX_TOOL_STEPS_GMAIL : MAX_TOOL_STEPS;
    let [assistantText, needSep, readCount] = ["", false, 0];
    const startedIds = new Set<string>();
    const emitStatus = (id: string, name: string) =>
      startedIds.has(id) || (mode === "trip" && name === "apply_small_change" && tracker.emailContentSeen)
        ? null
        : (startedIds.add(id),
          buildToolStatusEvent(name, mode, name === "read_gmail_message" ? ++readCount : undefined));

    for (let step = 0; step < maxSteps; step++) {
      if (signal?.aborted) return;
      let stepText = "";
      const stepCalls: provider.ProviderToolCall[] = [];
      const instructions = opts.buildInstructions(tracker.expired ? "expired" : tracker.state);
      for await (const c of provider.streamProviderTurn({
        config,
        instructions,
        messages: turnMessages,
        tools: toolsList,
        signal,
      })) {
        if (signal?.aborted) return;
        if (c.type === "text_delta") {
          if (needSep && !stepText.length && assistantText.trim() && c.text.trim()) {
            const sep = assistantText.endsWith("\n\n") ? "" : assistantText.endsWith("\n") ? "\n" : "\n\n";
            if (sep) {
              assistantText += sep;
              yield { type: "token", text: sep };
            }
            needSep = false;
          }
          stepText += c.text;
          assistantText += c.text;
          yield { type: "token", text: c.text };
        } else if (c.type === "tool_call_start") {
          const s = emitStatus(c.callId, c.name);
          if (s) yield s;
        } else if (c.type === "tool_call") stepCalls.push(c.call);
      }
      if (!stepCalls.length) break;
      if (assistantText.trim()) needSep = true;
      turnMessages.push({ role: "assistant", content: stepText, toolCalls: stepCalls });

      for (const tc of stepCalls) {
        if (signal?.aborted) return;
        await opts.refresh?.();
        const s = emitStatus(tc.id, tc.name);
        if (s) yield s;
        const parsed = tools.parseToolJson(tc.argumentsJson);
        let output: string;
        if (!parsed.ok) output = errFieldsOut(parsed.errors);
        else if (tc.name === "search_gmail_bookings" || tc.name === "read_gmail_message") {
          const res = await executeGmailTool(db, userId, tc, parsed.value, tracker);
          if ("expiredEvent" in res && res.expiredEvent) yield res.expiredEvent;
          output = res.output;
        } else output = (yield* opts.onDomainTool(tc, parsed.value, tracker)).output;
        turnMessages.push({ role: "tool", callId: tc.id, name: tc.name, output });
      }
      await opts.refresh?.();
    }
    if (signal?.aborted) return;
    const finalText = assistantText.trim() ? assistantText : opts.defaultReply();
    if (!assistantText.trim()) yield { type: "token", text: finalText };
    yield* opts.onFinalText(finalText);
  } catch (err) {
    if (signal?.aborted) return;
    if (err instanceof provider.AiProviderError) {
      if (err.code !== "aborted") yield { type: "error", code: err.code, message: err.message };
      return;
    }
    console.error(`[${logTag}] ${errorTag(err)}`);
    yield { type: "error", code: "ai_error", message: "Something went wrong talking to the AI planner. Try again." };
  }
}

async function applySmallChangeAction(
  db: Db,
  actor: Actor,
  tripId: string,
  snap: LiveTripSnapshot,
  val: unknown,
  later?: Later,
) {
  const v = tools.validateSmallChangeArgs(val, {
    trip: snap.trip,
    itemsById: snap.itemsById,
    liveItemCount: snap.items.length,
  });
  if (!v.ok) return fieldsRes(v.errors);
  try {
    const [now, d] = [new Date(), v.data];
    const before = d.action === "update_item" ? await getItem(db, actor, tripId, d.itemId, now) : null;
    const { item } =
      d.action === "add_item"
        ? { item: await createItemByAi(db, actor, tripId, d.input, now, later) }
        : await updateItemByAi(db, actor, tripId, d.itemId, d.patch, now, later);
    const undo =
      d.action === "add_item"
        ? { undoPayload: { kind: "delete_created" as const } }
        : before && item.version === before.version + 1
          ? {
              undoPayload: {
                kind: "restore_fields" as const,
                before: tools.buildUndoBeforeFields(itemInputOf(before), itemInputOf(item)),
              },
            }
          : {};
    const receipt: ai.DirectChangeReceipt = {
      kind: d.action,
      itemId: item.id,
      title: item.title,
      summary: d.summary,
      itemVersion: item.version,
      ...undo,
    };
    return { receipt, output: jsonOut({ ok: true, receipt }) };
  } catch (err) {
    if (err instanceof HttpError) {
      const f = err.fields ? { errors: err.fields } : {};
      return { output: jsonOut({ ok: false, code: err.code, message: err.message, ...f }) };
    }
    throw err;
  }
}

const propCtx = (s: LiveTripSnapshot, g: GmailTracker) => ({
  trip: s.trip,
  role: s.role,
  itemsById: s.itemsById,
  liveItemCount: s.items.length,
  ideasById: s.ideasById,
  ideasCount: s.ideas.length,
  pendingProposals: s.pendingProposals,
  readEmails: g.readEmails,
  uploadEvidence: g.uploadEvidence,
});

export async function* runTripChatEngine(p: {
  db: Kysely<DB>;
  actor: Actor;
  tripId: string;
  userMessageCreatedAt: Date | string;
  config: AiConfig;
  signal?: AbortSignal;
  later?: Later;
  transientUserMessageOverride?: string;
  uploadEvidence?: ai.UploadEvidence;
  uiContext?: ai.AiUiContext;
}): AsyncGenerator<ai.AiStreamEvent> {
  const [directChanges, createdProposalIds] = [[] as ai.DirectChangeReceipt[], [] as string[]];
  const turnMessages = toTurnMessages(
    await chatRepo.recentMessages(p.db, p.tripId, CONTEXT_MESSAGE_LIMIT),
    p.transientUserMessageOverride,
  );
  const [first, forecast] = await Promise.all([
    loadTripSnapshot(p.db, p.actor, p.tripId, new Date()),
    forecastSoon(p.db, p.actor, p.tripId),
  ]);
  let snapshot = first;
  let stale = false;
  const refresh = async () => {
    if (stale) {
      snapshot = await loadTripSnapshot(p.db, p.actor, p.tripId, new Date());
      stale = false;
    }
  };
  const hasUpload = Boolean(p.uploadEvidence);

  yield* runAiTurnEnvelope({
    db: p.db,
    userId: p.actor.userId,
    config: p.config,
    mode: "trip",
    logTag: "ai-chat",
    uploadEvidence: p.uploadEvidence,
    turnMessages,
    signal: p.signal,
    refresh,
    toolsList: (g) =>
      tools.tripChatTools(snapshot.role, { gmailConnected: g.connected, hasBookingAttachment: hasUpload }),
    buildInstructions: (gmailStatus) =>
      buildTripContext({
        ...snapshot,
        forecast,
        gmailStatus,
        hasBookingAttachment: hasUpload,
        uiContext: p.uiContext,
      }),
    onDomainTool: async function* (tc, parsedValue, g) {
      if (tc.name === "apply_small_change") {
        if (g.emailContentSeen) return errRes("email_read_direct_apply_locked", MSG.directEmailLocked);
        if (directChanges.length >= 1) return errRes("direct_apply_limit", MSG.directLimit);
        const res = await applySmallChangeAction(p.db, p.actor, p.tripId, snapshot, parsedValue, p.later);
        if ("receipt" in res && res.receipt) {
          directChanges.push(res.receipt);
          stale = true;
          yield { type: "direct_change", receipt: res.receipt };
        }
        return { output: res.output };
      }
      if (tc.name === "propose_changes") {
        const v = tools.validateTripProposalArgs(parsedValue, propCtx(snapshot, g));
        if (!v.ok) return fieldsRes(v.errors);
        const supersedeIds = v.data.supersedeOpIds ?? [];
        const { dto, superseded } = await p.db.transaction().execute(async (tx) => {
          const updatedOld: ai.TripProposalDTO[] = [];
          if (supersedeIds.length) {
            const byPid = new Map<string, Set<string>>();
            for (const prop of snapshot.pendingProposals) {
              for (const op of prop.ops) {
                if (op.status === "pending" && supersedeIds.includes(op.opId)) {
                  const set = byPid.get(prop.id) ?? new Set<string>();
                  set.add(op.opId);
                  byPid.set(prop.id, set);
                }
              }
            }
            const now = new Date();
            for (const [oldPid, opSet] of byPid.entries()) {
              const row = await chatRepo.loadProposalForUpdate(tx, p.tripId, oldPid);
              const curOps = parseProposalOps(row.ops_json);
              if (!canAccessProposalRow(row, p.actor.userId)) continue;
              let changed = false;
              for (const op of curOps) {
                if (op.status === "pending" && opSet.has(op.opId)) {
                  op.status = "dismissed";
                  changed = true;
                }
              }
              if (!changed) continue;
              const nextStatus = curOps.some((o) => o.status === "pending")
                ? "pending"
                : curOps.some((o) => o.status === "applied")
                  ? "applied"
                  : "discarded";
              const updatedRow = await chatRepo.updateProposal(tx, oldPid, {
                ops: curOps,
                status: nextStatus,
                resolvedAt: nextStatus === "pending" ? null : now,
              });
              updatedOld.push(proposalDto(updatedRow));
            }
          }
          const created = proposalDto(
            await chatRepo.insertProposal(tx, {
              tripId: p.tripId,
              createdByUserId: p.actor.userId,
              messageId: null,
              summary: v.data.summary,
              ops: v.data.ops,
            }),
          );
          if (updatedOld.length) await bumpTripVersion(tx, p.tripId);
          return { dto: created, superseded: updatedOld };
        });
        createdProposalIds.push(dto.id);
        stale = true;
        for (const oldProp of superseded) yield { type: "proposal_updated", proposal: oldProp };
        yield { type: "proposal", proposal: dto };
        return { output: jsonOut({ ok: true, proposalId: dto.id, opCount: dto.ops.length }) };
      }
      return errRes("unknown_tool", `Unknown tool: ${tc.name}.`);
    },
    defaultReply: () =>
      directChanges.length && createdProposalIds.length
        ? "Done — I updated that on your plan and staged the remaining suggestions for you to review."
        : directChanges.length === 1
          ? directChanges[0]!.summary
          : directChanges.length > 1
            ? `Updated ${directChanges.length} spots on your trip.`
            : createdProposalIds.length
              ? "I’ve staged those suggestions on your plan — feel free to tweak or apply them whenever you’re ready."
              : "Tell me what you’d like to plan, swap, or adjust next.",
    onFinalText: async function* (content) {
      const hasMeta = directChanges.length || createdProposalIds.length;
      const metadata: ai.ChatMessageMetadata | null = hasMeta
        ? {
            ...(directChanges.length ? { directChanges } : {}),
            ...(createdProposalIds.length ? { proposalId: createdProposalIds.at(-1) } : {}),
          }
        : null;
      const createdAt = new Date(Math.max(Date.now(), new Date(p.userMessageCreatedAt).getTime() + 1));
      const row = await chatRepo.insertMessage(p.db, {
        tripId: p.tripId,
        userId: null,
        role: "assistant",
        content,
        metadata,
        createdAt,
      });
      if (createdProposalIds.length) await chatRepo.linkProposalsToMessage(p.db, createdProposalIds, row.id);
      yield { type: "done", message: chatMessageDto(row) };
    },
  });
}

export async function streamTripChatTurn(
  db: Db,
  actor: Actor,
  tripId: string,
  message: string,
  signal?: AbortSignal,
  later?: Later,
  now = new Date(),
) {
  const config = await validateTripChatTurnStart(db, actor, tripId);
  const row = await chatRepo.insertMessage(db, {
    tripId,
    userId: actor.userId,
    role: "user",
    content: message,
    createdAt: now,
  });
  return runTripChatEngine({ db, actor, tripId, userMessageCreatedAt: row.created_at, config, signal, later });
}

export const validateDraftChatTurnStart = (actor: Actor): AiConfig => (
  requireOwnerAccount(actor),
  requireAiTurnConfig(actor)
);

export async function* runDraftChatEngine(p: {
  db: Db;
  actor: Actor;
  body: ai.DraftChatRequest;
  config: AiConfig;
  signal?: AbortSignal;
  transientUserMessageOverride?: string;
  uploadEvidence?: ai.UploadEvidence;
}): AsyncGenerator<ai.AiStreamEvent> {
  let emitted = false;
  const draftTrip = { ...p.body.draftTrip } as Partial<ai.DraftTripState>;
  let draftItems = [...p.body.draftItems];
  const hasUp = Boolean(p.uploadEvidence);
  const ctxFor = (g: GmailTracker) => ({
    draftTrip,
    draftItemCount: draftItems.length,
    draftItems,
    readEmails: g.readEmails,
    uploadEvidence: g.uploadEvidence,
  });

  yield* runAiTurnEnvelope({
    db: p.db,
    userId: p.actor.userId,
    config: p.config,
    mode: "draft",
    logTag: "ai-draft-chat",
    uploadEvidence: p.uploadEvidence,
    turnMessages: toTurnMessages(p.body.messages, p.transientUserMessageOverride),
    signal: p.signal,
    toolsList: (g) => tools.draftChatTools({ gmailConnected: g.connected, hasBookingAttachment: hasUp }),
    buildInstructions: (gmailStatus) =>
      buildDraftContext({ draftTrip, draftItems, gmailStatus, hasBookingAttachment: hasUp }),
    onDomainTool: async function* (tc, parsedValue, g) {
      if (tc.name !== "propose_changes")
        return errRes("unsupported_tool", "Only propose_changes is available before the trip is created.");
      const v = tools.validateDraftProposalArgs(parsedValue, ctxFor(g));
      if (!v.ok) return fieldsRes(v.errors);
      for (const op of v.data.ops) {
        if (op.kind === "set_trip_details") {
          for (const k of ["title", "destination", "startDate", "endDate", "timeZone", "budget"] as const)
            if (op[k] !== undefined) (draftTrip as Record<string, unknown>)[k] = op[k];
        } else if (op.kind === "add_item") {
          draftItems.push({ opId: op.opId, item: op.item });
        } else if (op.kind === "update_item") {
          draftItems = draftItems.map((d) =>
            d.opId === op.itemId ? { ...d, item: ai.applyPatchToProposedItem(d.item, op.patch) } : d,
          );
        } else if (op.kind === "delete_item") {
          draftItems = draftItems.filter((d) => d.opId !== op.itemId);
        }
      }
      emitted = true;
      yield { type: "draft_proposal", summary: v.data.summary, ops: v.data.ops };
      return { output: jsonOut({ ok: true, opCount: v.data.ops.length }) };
    },
    defaultReply: () =>
      emitted
        ? "I’ve updated the draft on the left — tweak anything you like and click Create trip when you’re ready."
        : "Tell me where you’d like to go, your rough dates or trip length, budget, and what kind of pace you enjoy.",
    onFinalText: async function* (text) {
      const content =
        text.length <= ai.MAX_CHAT_MESSAGE_CHARS ? text : `${text.slice(0, ai.MAX_CHAT_MESSAGE_CHARS - 1)}…`;
      yield { type: "done", message: { role: "assistant", content } };
    },
  });
}

export const streamDraftChatTurn = (db: Db, actor: Actor, body: ai.DraftChatRequest, signal?: AbortSignal) =>
  runDraftChatEngine({ db, actor, body, config: validateDraftChatTurnStart(actor), signal });
