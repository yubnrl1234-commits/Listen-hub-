import { messageId, parseMessageId } from "./id.js";
import {
  decodeEnvelope,
  resolveEnvelopeOptions,
  type DeleteEnvelope,
  type EditEnvelope,
  type EnvelopeIgnoreReason,
  type MessageEnvelopeOptions,
} from "./envelope.js";

export interface DecryptedMessageInput {
  /** Decrypted plaintext: ordinary text or U+0001 envelope. */
  plaintext: string;
  /** Server-stamped sender member id. */
  sender: string;
  /** 12-byte chat nonce as unpadded base64url. */
  nonce: string;
  /** Server-stamped time of the frame. */
  atMs: number;
}

export interface StoredQuote {
  id: string;
  snippet: string;
}

export interface StoredMessage {
  id: string;
  sender: string;
  text: string;
  quote: StoredQuote | null;
  edited: boolean;
  deleted: boolean;
}

export type MessageDiagnosticCode =
  | EnvelopeIgnoreReason
  | "duplicate_frame"
  | "forged_sender"
  | "out_of_window"
  | "stale_edit_counter"
  | "target_deleted"
  | "pending_expired";

export interface MessageDiagnostic {
  code: MessageDiagnosticCode;
  sender: string;
  nonce: string;
  targetId?: string;
}

export interface MessageStoreOutput {
  messages: StoredMessage[];
  diagnostics: MessageDiagnostic[];
}

export interface MessageStoreConfig {
  /** Injected clock for pending edits and deletes. */
  now?: () => number;
  /** Limit and window overrides; every field defaults to DEFAULT_MESSAGE_ENVELOPE_OPTIONS. */
  options?: Partial<MessageEnvelopeOptions>;
}

interface InternalMessage extends StoredMessage {
  atMs: number;
  lastEditN: number;
}

interface PendingAction {
  envelope: EditEnvelope | DeleteEnvelope;
  sender: string;
  nonce: string;
  atMs: number;
  arrivedAt: number;
}

/**
 * Deterministic message store for decrypted room messages. It applies replies,
 * edits and deletes and returns a snapshot of the visible messages plus
 * diagnostics for ignored input.
 */
export class MessageStore {
  private readonly now: () => number;
  private readonly options: MessageEnvelopeOptions;
  private readonly list: InternalMessage[] = [];
  private readonly byId = new Map<string, InternalMessage>();
  private readonly pending = new Map<string, PendingAction[]>();
  private readonly seenFrames = new Set<string>();
  private readonly allDiagnostics: MessageDiagnostic[] = [];

  constructor(config: MessageStoreConfig = {}) {
    this.now = config.now ?? (() => Date.now());
    this.options = resolveEnvelopeOptions(config.options ?? {});
  }

  /** Apply one decrypted input. Returns the full message list and new diagnostics. */
  receive(input: DecryptedMessageInput): MessageStoreOutput {
    const diagnostics: MessageDiagnostic[] = [];
    const now = this.now();
    this.prunePending(now, diagnostics);

    const id = messageId(input.sender, input.nonce);
    if (this.seenFrames.has(id)) {
      diagnostics.push({ code: "duplicate_frame", sender: input.sender, nonce: input.nonce });
      return this.finish(diagnostics);
    }
    this.seenFrames.add(id);

    const decoded = decodeEnvelope(input.plaintext, this.options);
    if (decoded.kind === "plain") {
      this.addMessage(input, id, decoded.text, null);
      this.applyPendingFor(id, now, diagnostics);
      return this.finish(diagnostics);
    }
    if (decoded.kind === "ignored") {
      diagnostics.push({ code: decoded.reason, sender: input.sender, nonce: input.nonce });
      return this.finish(diagnostics);
    }

    const envelope = decoded.envelope;
    if (envelope.t === "reply") {
      const quote: StoredQuote = { id: envelope.to, snippet: envelope.q ?? "" };
      this.addMessage(input, id, envelope.x, quote);
      this.applyPendingFor(id, now, diagnostics);
      return this.finish(diagnostics);
    }

    // Edit and delete.
    const target = parseMessageId(envelope.to);
    if (target === null) {
      diagnostics.push({
        code: "invalid_id",
        sender: input.sender,
        nonce: input.nonce,
        targetId: envelope.to,
      });
      return this.finish(diagnostics);
    }
    if (target.senderMemberId !== input.sender) {
      diagnostics.push({
        code: "forged_sender",
        sender: input.sender,
        nonce: input.nonce,
        targetId: envelope.to,
      });
      return this.finish(diagnostics);
    }

    const stored = this.byId.get(envelope.to);
    if (stored === undefined) {
      const actions = this.pending.get(envelope.to) ?? [];
      actions.push({
        envelope,
        sender: input.sender,
        nonce: input.nonce,
        atMs: input.atMs,
        arrivedAt: now,
      });
      this.pending.set(envelope.to, actions);
      return this.finish(diagnostics);
    }

    this.applyAction(
      stored,
      envelope,
      input.sender,
      input.nonce,
      input.atMs,
      diagnostics,
    );
    return this.finish(diagnostics);
  }

  /** Process timer-driven pending expiry. */
  tick(): MessageStoreOutput {
    const diagnostics: MessageDiagnostic[] = [];
    this.prunePending(this.now(), diagnostics);
    return this.finish(diagnostics);
  }

  /** Snapshot of all visible messages in arrival order. */
  messages(): StoredMessage[] {
    return this.list.map((stored) => this.clone(stored));
  }

  /** All diagnostics recorded so far. */
  diagnostics(): MessageDiagnostic[] {
    return this.allDiagnostics.map((entry) => ({ ...entry }));
  }

  private addMessage(
    input: DecryptedMessageInput,
    id: string,
    text: string,
    quote: StoredQuote | null,
  ): void {
    const stored: InternalMessage = {
      id,
      sender: input.sender,
      text,
      quote: quote === null ? null : { id: quote.id, snippet: quote.snippet },
      edited: false,
      deleted: false,
      atMs: input.atMs,
      lastEditN: 0,
    };
    this.list.push(stored);
    this.byId.set(id, stored);
  }

  private applyAction(
    target: InternalMessage,
    envelope: EditEnvelope | DeleteEnvelope,
    sender: string,
    nonce: string,
    atMs: number,
    diagnostics: MessageDiagnostic[],
  ): void {
    const targetParts = parseMessageId(envelope.to);
    if (targetParts === null || targetParts.senderMemberId !== sender || target.sender !== sender) {
      diagnostics.push({ code: "forged_sender", sender, nonce, targetId: envelope.to });
      return;
    }
    if (envelope.t === "edit") {
      if (target.deleted) {
        diagnostics.push({ code: "target_deleted", sender, nonce, targetId: envelope.to });
        return;
      }
      if (envelope.n <= target.lastEditN) {
        diagnostics.push({ code: "stale_edit_counter", sender, nonce, targetId: envelope.to });
        return;
      }
      if (atMs - target.atMs > this.options.editWindowMs) {
        diagnostics.push({ code: "out_of_window", sender, nonce, targetId: envelope.to });
        return;
      }
      target.text = envelope.x;
      target.edited = true;
      target.lastEditN = envelope.n;
      return;
    }
    if (atMs - target.atMs > this.options.deleteWindowMs) {
      diagnostics.push({ code: "out_of_window", sender, nonce, targetId: envelope.to });
      return;
    }
    target.deleted = true;
    target.text = "";
    target.quote = null;
  }

  private applyPendingFor(id: string, now: number, diagnostics: MessageDiagnostic[]): void {
    const actions = this.pending.get(id);
    if (actions === undefined) return;
    this.pending.delete(id);
    const target = this.byId.get(id);
    if (target === undefined) return;
    for (const action of actions) {
      if (now - action.arrivedAt > this.options.pendingWindowMs) {
        diagnostics.push({
          code: "pending_expired",
          sender: action.sender,
          nonce: action.nonce,
          targetId: id,
        });
        continue;
      }
      this.applyAction(
        target,
        action.envelope,
        action.sender,
        action.nonce,
        action.atMs,
        diagnostics,
      );
    }
  }

  private prunePending(now: number, diagnostics: MessageDiagnostic[]): void {
    for (const [targetId, actions] of [...this.pending]) {
      const kept: PendingAction[] = [];
      for (const action of actions) {
        if (now - action.arrivedAt > this.options.pendingWindowMs) {
          diagnostics.push({
            code: "pending_expired",
            sender: action.sender,
            nonce: action.nonce,
            targetId,
          });
        } else {
          kept.push(action);
        }
      }
      if (kept.length === 0) this.pending.delete(targetId);
      else this.pending.set(targetId, kept);
    }
  }

  private clone(stored: InternalMessage): StoredMessage {
    return {
      id: stored.id,
      sender: stored.sender,
      text: stored.text,
      quote: stored.quote === null ? null : { id: stored.quote.id, snippet: stored.quote.snippet },
      edited: stored.edited,
      deleted: stored.deleted,
    };
  }

  private finish(diagnostics: MessageDiagnostic[]): MessageStoreOutput {
    for (const entry of diagnostics) this.allDiagnostics.push({ ...entry });
    return { messages: this.messages(), diagnostics };
  }
}
