import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle, RotateCcw, Send, X } from "lucide-react";
import type { DesignComment } from "../../../api/designs";
import type { ReviewCommentEntry } from "../../../api/tasks";
import { useBanner } from "../../../context";
import { CommentCard } from "../../Review/InlineComment";
import { ReviewComments } from "../../Review/ReviewComments";

/** What a thread shows of a comment: Design's and Sketch's comments both have it. */
export type ThreadComment = Pick<DesignComment, "author" | "content" | "timestamp" | "status" | "replies">;

interface Props {
  /** Viewport point the thread opens beside. */
  at: { x: number; y: number };
  /** The thread; absent while writing a new comment. */
  comment?: ReviewCommentEntry;
  /** What the comment is on: "Overview · button.primary". */
  target: string;
  canSend: boolean;
  /** Save a comment or a reply. The agent hears of it only when it is sent. */
  onSubmit: (text: string) => Promise<void>;
  /** Hand the thread to the agent; absent where there is no agent of the reader's. */
  onSend?: () => void;
  onResolve?: () => void;
  onClose: () => void;
  /** False where the thread can only be read. */
  compose?: boolean;
  /** Rewrite the comment, or a reply. */
  onEdit?: (text: string, replyId?: number) => Promise<void>;
  /** Delete a reply, or, without one, the comment and its whole thread. */
  onDelete?: (replyId?: number) => Promise<void>;
}

const WIDTH = 380;

/** A comment thread on an element (a page's or a sketch's): what was said, a reply box, and a way to hand it to the agent. */
export function DesignThread({ at, comment, target, canSend, onSubmit, onSend, onResolve, onClose, compose = true, onEdit, onDelete }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const { showBanner } = useBanner();
  const resolved = comment?.status === "resolved";
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isNew = !comment;

  useEffect(() => {
    if (isNew) inputRef.current?.focus();
  }, [isNew]);

  // The reply box grows with what is written, up to a few lines.
  useEffect(() => {
    const input = inputRef.current;
    if (isNew || !input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + 2}px`;
  }, [isNew, text]);

  // A reply that was added comes into view.
  const replies = comment?.replies.length ?? 0;
  const shownReplies = useRef(replies);
  useEffect(() => {
    const list = listRef.current;
    if (list && replies > shownReplies.current) list.scrollTop = list.scrollHeight;
    shownReplies.current = replies;
  }, [replies]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey);
    // After this click: the one that opened the thread must not close it.
    const timer = window.setTimeout(() => window.addEventListener("pointerdown", onDown), 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [onClose]);

  const submit = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await onSubmit(value);
      setText("");
    } catch (cause) {
      setFailed((cause as { message?: string })?.message ?? "Couldn't save the comment");
    } finally {
      setBusy(false);
    }
  };

  const change = async (work: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await work();
    } catch (cause) {
      setFailed((cause as { message?: string })?.message ?? fallback);
    } finally {
      setBusy(false);
    }
  };
  const left = Math.max(8, Math.min(at.x + 14, window.innerWidth - WIDTH - 8));
  const top = Math.max(8, Math.min(at.y - 12, window.innerHeight - (comment ? 428 : 380)));

  return createPortal(
    <div ref={rootRef} className="design-thread" style={{ left, top, width: WIDTH }} role="dialog" aria-label="Comment thread"
      onKeyDown={(event) => {
        // Escape leaves what is being written, not the thread.
        if (!comment || event.key !== "Escape" || !(event.target instanceof HTMLTextAreaElement)) return;
        if (event.target === inputRef.current && !text) return;
        event.nativeEvent.stopPropagation();
        event.target.blur();
      }}
    >
      <div className="design-thread-head">
        <span className="design-thread-target" title={target}>{target}</span>
        {resolved ? <span className="design-thread-status">Resolved</span> : null}
        {comment && onSend && canSend ? (
          <button
            type="button"
            className="design-icon-btn"
            onClick={() => {
              onSend();
              showBanner("Comment sent to active Agent Chat Session", "success");
            }}
            title="Send to active Agent Chat Session"
            aria-label="Send to the agent"
          >
            <Send size={14} />
          </button>
        ) : null}
        {comment && onResolve ? (
          <button type="button" className="design-icon-btn" onClick={onResolve} title={resolved ? "Reopen" : "Resolve"} aria-label={resolved ? "Reopen" : "Resolve"}>
            {resolved ? <RotateCcw size={14} /> : <CheckCircle size={14} />}
          </button>
        ) : null}
        {comment && (onResolve || (onSend && canSend)) ? <span className="design-thread-rule" /> : null}
        <button type="button" className="design-icon-btn" onClick={onClose} title="Close" aria-label="Close">
          <X size={15} />
        </button>
      </div>
      {comment ? (
        <div ref={listRef} className="design-thread-list">
          <ReviewComments>
            <CommentCard
              compact
              comment={comment}
              onEdit={onEdit ? (_id, value) => void change(() => onEdit(value), "Couldn't save the change") : undefined}
              onEditReply={onEdit ? (_id, reply, value) => void change(() => onEdit(value, reply), "Couldn't save the change") : undefined}
              // The thread is gone with its comment.
              onDelete={onDelete ? () => void change(async () => { await onDelete(); onClose(); }, "Couldn't delete it") : undefined}
              onDeleteReply={onDelete ? (_id, reply) => void change(() => onDelete(reply), "Couldn't delete it") : undefined}
            />
          </ReviewComments>
        </div>
      ) : null}
      {comment && !compose ? (
        failed ? <div className="design-thread-error design-thread-pad">{failed}</div> : null
      ) : (
        <div className={`design-thread-compose${comment ? " is-reply" : ""}`}>
          <textarea
            ref={inputRef}
            value={text}
            rows={comment ? 1 : 3}
            placeholder={comment ? "Reply" : "Add a comment"}
            aria-label={comment ? "Reply" : "Comment"}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          {failed ? <div className="design-thread-error">{failed}</div> : null}
          {!comment || text.trim() ? (
            <div className="design-thread-foot">
              <span />
              <button type="button" className="design-btn is-primary" disabled={!text.trim() || busy} onClick={() => void submit()}>
                {comment ? "Reply" : "Comment"}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>,
    document.body,
  );
}
