import { useEffect, useRef } from "react";
import { useBanner, useNotifications } from "../../context";
import { useIsMobile } from "../../hooks";
import { useEscapeScope } from "../../keyboard/useEscapeScope";
import type { InboxItem } from "../../notifications/inboxModel";
import { openPlace } from "../../orbit/blitz/blitzStore";

interface UseNotificationPopoverOptions {
  isOpen: boolean;
  onClose: () => void;
  onNavigate?: (page: string, data?: Record<string, unknown>) => void;
}

/** What opening the inbox and its notifications does. */
export function useNotificationPopover({ isOpen, onClose, onNavigate }: UseNotificationPopoverOptions) {
  const { shownMachine, removeNotifications } = useNotifications();
  const { showBanner } = useBanner();
  const popoverRef = useRef<HTMLDivElement>(null);
  const { isMobile } = useIsMobile();
  useEscapeScope(isOpen, onClose);

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return;

    function handleMouseDown(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    }

    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [isOpen, onClose]);

  const openNotification = async (item: InboxItem) => {
    onClose();
    const place = { machineId: item.machineId, projectId: item.project_id, taskId: item.task_id, chatId: item.chat_id };
    try {
      const where = item.machineId === shownMachine ? "here" : await openPlace(place);
      // chat_id is null where no Session is named; that opens the Task only.
      if (where === "here") {
        onNavigate?.("tasks", {
          taskId: item.task_id,
          projectId: item.project_id,
          taskKnown: true,
          viewMode: "terminal",
          ...(item.chat_id ? { chatId: item.chat_id } : {}),
        });
      }
      // Only what was reached has been seen.
      void removeNotifications([item]);
    } catch (error) {
      showBanner((error as Error).message, "error");
    }
  };

  return { openNotification, popoverRef, isMobile };
}
