import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, MessageCircle, Send, Trash2, X } from "lucide-react";
import { cn } from "../lib/utils";
import { IconButton } from "../primitives/IconButton";
import { Button } from "../ui/button";
import { springFast } from "../lib/motion";
import type { CommentsStore } from "./useComments";

export interface CommentListProps {
  store: CommentsStore;
  onSendAll: () => void;
}

/** Collapsible "Comments" section in the inspector panel, mirroring QueueList. */
export function CommentList({ store, onSendAll }: CommentListProps) {
  const [open, setOpen] = React.useState(true);
  const { pins, sending, unresolvedCount } = store;
  const hasItems = pins.length > 0;

  return (
    <AnimatePresence initial={false}>
      {hasItems && (
        <motion.div
          key="comments"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 40 }}
          className="w-full overflow-hidden border-b border-border-subtle bg-surface-raised"
        >
          <div
            className="flex items-center justify-between h-8 px-s-400 cursor-pointer group/head"
            onClick={() => setOpen((v) => !v)}
          >
            <div className="flex items-center gap-s-200 text-t-sm">
              <motion.span
                animate={{ rotate: open ? 0 : -90 }}
                transition={springFast}
                className="inline-flex text-icon-tertiary"
              >
                <ChevronDown size={12} />
              </motion.span>
              <MessageCircle size={12} className="text-icon-tertiary" />
              <span className="font-semibold text-text-default">Comments</span>
              <span className="inline-flex items-center justify-center h-4 min-w-4 px-1 rounded-r-xs text-t-xs font-medium bg-accent-brand-subtle text-accent-brand">
                {unresolvedCount}
              </span>
            </div>
            <div className="flex items-center gap-s-100" onClick={(e) => e.stopPropagation()}>
              <IconButton
                icon={<Trash2 size={12} />}
                label="Clear comments on this page"
                onClick={store.clearPage}
                size="sm"
                disabled={sending}
              />
            </div>
          </div>
          <AnimatePresence initial={false}>
            {open && (
              <motion.div
                key="body"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ type: "spring", stiffness: 460, damping: 42 }}
                className="overflow-hidden"
              >
                <ul className="flex flex-col gap-s-100 px-s-300 pb-s-200">
                  <AnimatePresence initial={false}>
                    {pins.map((pin) => (
                      <motion.li
                        key={pin.id}
                        layout
                        initial={{ opacity: 0, y: -6, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, x: 20, height: 0, marginTop: 0, marginBottom: 0 }}
                        transition={springFast}
                        className={cn(
                          "group/item relative flex items-start gap-s-200 rounded-r-md cursor-pointer",
                          "bg-surface-default hover:bg-surface-hover",
                          "shadow-[inset_0_0_0_1px_theme(colors.border-subtle)]",
                          "px-s-200 py-s-150 transition-colors duration-120",
                          pin.resolved && "opacity-55",
                        )}
                        onClick={() => {
                          store.scrollToPin(pin.id);
                          store.setActivePinId(pin.id);
                        }}
                      >
                        <span
                          className={cn(
                            "inline-flex items-center justify-center shrink-0 mt-px",
                            "w-4.5 h-4.5 min-w-[18px] min-h-[18px] rounded-full rounded-bl-none",
                            "text-t-xs font-bold text-white",
                            pin.resolved ? "bg-neutral-400" : "bg-[#5b8cff]",
                          )}
                        >
                          {pin.resolved ? <Check size={10} strokeWidth={3} /> : pin.number}
                        </span>
                        <p
                          className={cn(
                            "flex-1 min-w-0 text-t-sm text-text-secondary line-clamp-2",
                            pin.resolved && "line-through",
                          )}
                        >
                          {pin.text || <span className="italic text-text-tertiary">(empty)</span>}
                        </p>
                        <div
                          className="flex items-center gap-s-100 shrink-0 opacity-0 group-hover/item:opacity-100 transition-opacity duration-120"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <motion.button
                            type="button"
                            onClick={() => store.toggleResolved(pin.id)}
                            aria-label={pin.resolved ? "Reopen comment" : "Resolve comment"}
                            whileHover={{ scale: 1.12 }}
                            whileTap={{ scale: 0.88 }}
                            transition={springFast}
                            disabled={sending}
                            className={cn(
                              "inline-flex h-5 w-5 items-center justify-center rounded-r-sm",
                              "text-icon-tertiary hover:text-accent-success hover:bg-surface-hover",
                              "disabled:opacity-40 disabled:pointer-events-none",
                            )}
                          >
                            <Check size={11} />
                          </motion.button>
                          <motion.button
                            type="button"
                            onClick={() => store.deletePin(pin.id)}
                            aria-label="Delete comment"
                            whileHover={{ scale: 1.12 }}
                            whileTap={{ scale: 0.88 }}
                            transition={springFast}
                            disabled={sending}
                            className={cn(
                              "inline-flex h-5 w-5 items-center justify-center rounded-r-sm",
                              "text-icon-tertiary hover:text-accent-danger hover:bg-accent-danger-subtle",
                              "disabled:opacity-40 disabled:pointer-events-none",
                            )}
                          >
                            <X size={11} />
                          </motion.button>
                        </div>
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
                {unresolvedCount > 0 && (
                  <div className="px-s-300 pb-s-300">
                    <Button
                      variant="primary"
                      size="md"
                      onClick={onSendAll}
                      disabled={sending}
                      className="w-full"
                    >
                      {sending ? (
                        `Sending ${unresolvedCount}…`
                      ) : (
                        <>
                          <Send size={13} />
                          Send {unresolvedCount} comment{unresolvedCount === 1 ? "" : "s"} to Claude
                        </>
                      )}
                    </Button>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
