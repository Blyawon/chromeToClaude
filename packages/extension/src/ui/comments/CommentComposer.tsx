import * as React from "react";
import { motion } from "framer-motion";
import { Check, CheckCircle2, Trash2, X } from "lucide-react";
import { cn } from "../lib/utils";
import { springFast } from "../lib/motion";
import { Button } from "../ui/button";
import { IconButton } from "../primitives/IconButton";
import type { CommentPin } from "../../content/comments";
import type { PinPosition } from "./useComments";

const COMPOSER_W = 264;
const COMPOSER_EST_H = 170;
const MAX_COMMENT_LEN = 2000;

export interface CommentComposerProps {
  pin: CommentPin;
  position: PinPosition;
  onSave: (text: string) => void;
  onCancel: () => void;
  onToggleResolved: () => void;
  onDelete: () => void;
}

/** Small Figma-style bubble next to the active pin for writing the comment. */
export function CommentComposer({
  pin,
  position,
  onSave,
  onCancel,
  onToggleResolved,
  onDelete,
}: CommentComposerProps) {
  const [draft, setDraft] = React.useState(pin.text);
  const ref = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => {
    // Autofocus with the caret at the end.
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  // Flip near the right/bottom viewport edges so the bubble stays on screen.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left =
    position.x + 16 + COMPOSER_W > vw
      ? Math.max(8, position.x - COMPOSER_W - 16)
      : position.x + 16;
  const top = Math.max(8, Math.min(vh - COMPOSER_EST_H - 8, position.y - 28));

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // The page must never see keystrokes typed into a comment.
    e.stopPropagation();
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      onSave(draft);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.92, y: 4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={springFast}
      style={{ left, top, width: COMPOSER_W }}
      className={cn(
        "absolute pointer-events-auto flex flex-col gap-s-200 p-s-300",
        "bg-surface-default text-text-default rounded-r-lg border border-border-default shadow-depth-4",
      )}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <span className="text-t-sm font-semibold">
          Comment #{pin.number}
          {pin.resolved && <span className="ml-s-150 text-text-tertiary font-normal">resolved</span>}
        </span>
        <div className="flex items-center gap-s-100">
          <IconButton
            icon={<CheckCircle2 size={13} />}
            label={pin.resolved ? "Reopen" : "Mark resolved"}
            onClick={onToggleResolved}
            size="sm"
          />
          <IconButton icon={<Trash2 size={13} />} label="Delete comment" onClick={onDelete} size="sm" />
          <IconButton icon={<X size={13} />} label="Close" onClick={onCancel} size="sm" />
        </div>
      </div>
      <textarea
        ref={ref}
        value={draft}
        maxLength={MAX_COMMENT_LEN}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        rows={3}
        placeholder="Describe the change for Claude — e.g. this button should be primary"
        className={cn(
          "w-full resize-none bg-surface-raised text-t-md text-text-default rounded-r-md px-s-200 py-s-150",
          "placeholder:text-text-tertiary outline-none leading-[1.45]",
          "shadow-[inset_0_0_0_1px_theme(colors.border-subtle)]",
          "focus:shadow-focus-inset",
        )}
      />
      <div className="flex items-center justify-end gap-s-200">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={() => onSave(draft)}
          disabled={!draft.trim() && !pin.text.trim()}
        >
          <Check size={13} strokeWidth={2.5} />
          Save
        </Button>
      </div>
    </motion.div>
  );
}
