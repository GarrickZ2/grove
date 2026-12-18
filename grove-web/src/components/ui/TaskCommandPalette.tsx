import { useEscapeScope } from "../../keyboard/useEscapeScope";
import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { Code, Laptop, Zap } from "lucide-react";
import type { Task } from "../../data/types";
import { useCommand } from "../../keyboard";
import { OrbitCommandPalette, PaletteEmpty, PaletteItem } from "../../orbit/ui/CommandPalette";

interface TaskCommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  tasks: Task[];
  selectedTask: Task | null;
  onTaskSelect: (task: Task) => void;
}

/** Match TaskListItem icon logic: Local=Laptop, Agent=Zap, Regular=Code */
function getTaskIcon(task: Task) {
  if (task.isLocal) return { Icon: Laptop, color: "var(--color-accent)" };
  if (task.createdBy === "agent") return { Icon: Zap, color: "var(--color-info)" };
  return { Icon: Code, color: "var(--color-highlight)" };
}

export function TaskCommandPalette({ isOpen, onClose, tasks, selectedTask, onTaskSelect }: TaskCommandPaletteProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  useEscapeScope(isOpen, onClose);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isKeyboardNav = useRef(false);

  // Exclude archived tasks, then apply search filter
  const activeTasks = useMemo(() => tasks.filter((t) => t.status !== "archived"), [tasks]);

  const filteredTasks = useMemo(() => {
    if (!searchQuery) return activeTasks;
    const q = searchQuery.toLowerCase();
    return activeTasks.filter((t) =>
      t.name.toLowerCase().includes(q) ||
      t.branch.toLowerCase().includes(q)
    );
  }, [activeTasks, searchQuery]);

  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSearchQuery("");
      // Pre-select the current task
      const currentIdx = activeTasks.findIndex((t) => t.id === selectedTask?.id);
       
      setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen, activeTasks, selectedTask]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHighlightedIndex(0);
  }, [searchQuery]);

  useEffect(() => {
    if (!isKeyboardNav.current) return;
    isKeyboardNav.current = false;
    if (!listRef.current) return;
    const items = listRef.current.querySelectorAll("[data-palette-item]");
    const item = items[highlightedIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex]);

  const handleSelect = useCallback((task: Task) => {
    onTaskSelect(task);
    onClose();
  }, [onTaskSelect, onClose]);

  // Register the `palette.task.select` catalog command so it is
  // discoverable / rebindable. Mirrors the local Enter key path; the
  // local onKeyDown still handles Enter directly since this palette
  // uses a separate scope for Escape.
  useCommand(
    "palette.task.select",
    () => {
      const task = filteredTasks[highlightedIndex];
      if (task) handleSelect(task);
    },
    { enabled: () => isOpen && filteredTasks.length > 0 },
  );

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        isKeyboardNav.current = true;
        setHighlightedIndex((prev) =>
          prev < filteredTasks.length - 1 ? prev + 1 : 0
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        isKeyboardNav.current = true;
        setHighlightedIndex((prev) =>
          prev > 0 ? prev - 1 : filteredTasks.length - 1
        );
        break;
      case "Enter":
        e.preventDefault();
        if (filteredTasks[highlightedIndex]) {
          handleSelect(filteredTasks[highlightedIndex]);
        }
        break;
      case "Escape":
        e.preventDefault();
        onClose();
        break;
    }
  }, [filteredTasks, highlightedIndex, handleSelect, onClose]);

  return (
    <OrbitCommandPalette
      open={isOpen}
      onClose={onClose}
      label="Switch task"
      query={searchQuery}
      onQueryChange={setSearchQuery}
      placeholder="Search tasks…"
      inputRef={inputRef}
      onKeyDown={handleKeyDown}
      listRef={listRef}
      scope="Tasks"
      hints={[
        { keys: ["↑", "↓"], label: "Navigate" },
        { keys: ["↵"], label: "Select" },
        { keys: ["Esc"], label: "Close" },
      ]}
    >
      {filteredTasks.length === 0 ? (
        <PaletteEmpty>{activeTasks.length === 0 ? "No active tasks in this project" : "No tasks found"}</PaletteEmpty>
      ) : (
        filteredTasks.map((task, index) => {
          const { Icon, color } = getTaskIcon(task);
          return (
            <PaletteItem
              key={task.id}
              data-palette-item
              active={index === highlightedIndex}
              icon={<Icon aria-hidden="true" />}
              iconStyle={{ color }}
              title={task.name}
              meta={task.branch ? <span className="oui-mono">{task.branch}</span> : undefined}
              trailing={selectedTask?.id === task.id ? <span className="oui-pal-current">Current</span> : undefined}
              onClick={() => handleSelect(task)}
              onMouseEnter={() => setHighlightedIndex(index)}
            />
          );
        })
      )}
    </OrbitCommandPalette>
  );
}
