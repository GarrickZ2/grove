import { useState } from "react";
import { apiAt } from "../../api/client";
import type { PermissionOption } from "../../utils/permissionOptions";
import type { BlitzItem } from "./blitzModel";

/** Answers a permission the Agent asked for, the same request the tray sends. */
export function useAnswerPermission(item: BlitzItem, base: string | null): [string | null, (option: PermissionOption) => void] {
  const [answering, setAnswering] = useState<string | null>(null);
  const answer = (option: PermissionOption) => {
    setAnswering(option.option_id);
    void apiAt(base).post("/api/v1/tray/resolve-permission", { projectId: item.projectId, taskId: item.taskId, chatId: item.chatId, optionId: option.option_id })
      .catch(() => undefined)
      .finally(() => setAnswering(null));
  };
  return [answering, answer];
}
