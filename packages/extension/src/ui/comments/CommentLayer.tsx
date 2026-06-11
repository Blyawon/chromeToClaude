import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check } from "lucide-react";
import { cn } from "../lib/utils";
import { springFast } from "../lib/motion";
import type { CommentsStore } from "./useComments";
import { CommentComposer } from "./CommentComposer";

/**
 * Full-viewport overlay that renders the numbered comment pins and the
 * composer bubble for the active pin. Mounted inside the inspector's shadow
 * root as a sibling of the panel; pointer events pass through everywhere
 * except the pins/composer themselves.
 */
export function CommentLayer({ store }: { store: CommentsStore }) {
  const { pins, positions, activePinId } = store;
  const activePin = activePinId ? pins.find((p) => p.id === activePinId) ?? null : null;
  const activePos = activePinId ? positions[activePinId] : undefined;

  return (
    <div className="fixed inset-0 pointer-events-none z-[2147483646]">
      <AnimatePresence>
        {pins.map((pin) => {
          const pos = positions[pin.id];
          if (!pos || !pos.visible) return null;
          const isActive = pin.id === activePinId;
          return (
            <motion.button
              key={pin.id}
              type="button"
              initial={{ scale: 0.5, opacity: 0 }}
              animate={{ scale: isActive ? 1.15 : 1, opacity: 1 }}
              exit={{ scale: 0.5, opacity: 0 }}
              transition={springFast}
              onClick={(e) => {
                e.stopPropagation();
                store.setActivePinId(isActive ? null : pin.id);
              }}
              title={pin.text ? pin.text.slice(0, 140) : "(no comment text yet)"}
              aria-label={`Comment ${pin.number}`}
              style={{ left: pos.x, top: pos.y }}
              className={cn(
                "absolute pointer-events-auto select-none",
                // Anchor = the pin's bottom-left "tail" corner.
                "-translate-y-full flex items-center justify-center",
                "w-6 h-6 rounded-full rounded-bl-none border-2 border-white",
                "text-[11px] font-bold text-white shadow-depth-3 cursor-pointer",
                "transition-colors duration-120",
                pin.resolved
                  ? "bg-neutral-400 hover:bg-neutral-500"
                  : pos.detached
                    ? "bg-amber-500 hover:bg-amber-600"
                    : "bg-[#5b8cff] hover:bg-[#4a7af0]",
              )}
            >
              {pin.resolved ? <Check size={12} strokeWidth={3} /> : pin.number}
            </motion.button>
          );
        })}
      </AnimatePresence>

      {activePin && activePos && activePos.visible && (
        <CommentComposer
          key={activePin.id}
          pin={activePin}
          position={activePos}
          onSave={(text) => {
            const trimmed = text.trim();
            if (!trimmed) {
              store.deletePin(activePin.id);
            } else {
              store.updateText(activePin.id, trimmed);
            }
            store.setActivePinId(null);
          }}
          onCancel={() => {
            // Brand-new empty pin abandoned → drop it (Figma behavior).
            if (!activePin.text.trim()) store.deletePin(activePin.id);
            store.setActivePinId(null);
          }}
          onToggleResolved={() => store.toggleResolved(activePin.id)}
          onDelete={() => store.deletePin(activePin.id)}
        />
      )}
    </div>
  );
}
