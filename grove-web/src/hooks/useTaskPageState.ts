import { useState, useCallback, useMemo } from "react";
import type { Task } from "../data/types";
import type { PanelType } from "../components/Tasks/PanelSystem/types";

/**
 * Task page state
 */
interface TaskPageState {
  selectedTask: Task | null;
  /** A selected task is always open in its workspace: there is no list or
   *  overview to return to. */
  inWorkspace: boolean;
  operationMessage: string | null;
  pendingPanel: PanelType | null;
}

/**
 * Task page handlers
 */
interface TaskPageHandlers {
  setSelectedTask: (task: Task | null) => void;
  showMessage: (message: string) => void;
  setPendingPanel: (panel: PanelType | null) => void;
}

/**
 * Hook for managing task page state
 *
 * @returns [state, handlers]
 */
export function useTaskPageState(): [TaskPageState, TaskPageHandlers] {
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const inWorkspace = selectedTask !== null;
  const [operationMessage, setOperationMessage] = useState<string | null>(null);
  const [pendingPanel, setPendingPanel] = useState<PanelType | null>(null);

  // Show toast message
  const showMessage = useCallback((message: string) => {
    setOperationMessage(message);
    setTimeout(() => setOperationMessage(null), 3000);
  }, []);

  const state: TaskPageState = useMemo(() => ({
    selectedTask,
    inWorkspace,
    operationMessage,
    pendingPanel,
  }), [selectedTask, inWorkspace, operationMessage, pendingPanel]);

  const handlers: TaskPageHandlers = useMemo(() => ({
    setSelectedTask,
    showMessage,
    setPendingPanel,
  }), [showMessage]);

  return [state, handlers];
}
