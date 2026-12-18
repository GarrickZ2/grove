import { useEscapeScope } from "../../keyboard/useEscapeScope";
import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { useProject, useTheme } from "../../context";
import type { Project } from "../../data/types";
import { getProjectStyle } from "../../utils/projectStyle";
import { useCommand } from "../../keyboard";
import { OrbitCommandPalette, PaletteEmpty, PaletteItem } from "../../orbit/ui/CommandPalette";

interface ProjectCommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onProjectSelect?: () => void;
}

export function ProjectCommandPalette({ isOpen, onClose, onProjectSelect }: ProjectCommandPaletteProps) {
  const { selectedProject, projects, selectProject, refreshProjects } = useProject();
  const { theme } = useTheme();
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  useEscapeScope(isOpen, onClose);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isKeyboardNav = useRef(false);

  const filteredProjects = useMemo(() => {
    if (!searchQuery) return projects;
    const q = searchQuery.toLowerCase();
    return projects.filter((p) => p.name.toLowerCase().includes(q));
  }, [projects, searchQuery]);

  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSearchQuery("");
       
      setHighlightedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
      // Refresh project list so newly registered/renamed projects appear
      // without requiring the sidebar ProjectSelector to be opened first.
      void refreshProjects();
    }
  }, [isOpen, refreshProjects]);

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

  const handleSelect = useCallback((project: Project) => {
    const switched = selectedProject?.id !== project.id;
    selectProject(project);
    onClose();
    if (switched) onProjectSelect?.();
  }, [selectedProject, selectProject, onClose, onProjectSelect]);

  // Register the `palette.project.select` catalog command so it is
  // discoverable / rebindable. Mirrors the local Enter key path; the
  // local onKeyDown still handles Enter directly since this palette
  // uses a separate scope for Escape.
  useCommand(
    "palette.project.select",
    () => {
      const project = filteredProjects[highlightedIndex];
      if (project) handleSelect(project);
    },
    { enabled: () => isOpen && filteredProjects.length > 0 },
  );

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        isKeyboardNav.current = true;
        setHighlightedIndex((prev) =>
          prev < filteredProjects.length - 1 ? prev + 1 : 0
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        isKeyboardNav.current = true;
        setHighlightedIndex((prev) =>
          prev > 0 ? prev - 1 : filteredProjects.length - 1
        );
        break;
      case "Enter":
        e.preventDefault();
        if (filteredProjects[highlightedIndex]) {
          handleSelect(filteredProjects[highlightedIndex]);
        }
        break;
      case "Escape":
        e.preventDefault();
        onClose();
        break;
    }
  }, [filteredProjects, highlightedIndex, handleSelect, onClose]);

  return (
    <OrbitCommandPalette
      open={isOpen}
      onClose={onClose}
      label="Switch project"
      query={searchQuery}
      onQueryChange={setSearchQuery}
      placeholder="Search projects…"
      inputRef={inputRef}
      onKeyDown={handleKeyDown}
      listRef={listRef}
      scope="Projects"
      hints={[
        { keys: ["↑", "↓"], label: "Navigate" },
        { keys: ["↵"], label: "Select" },
        { keys: ["Esc"], label: "Close" },
      ]}
    >
      {filteredProjects.length === 0 ? (
        <PaletteEmpty>No projects found</PaletteEmpty>
      ) : (
        filteredProjects.map((project, index) => {
          const { color, Icon } = getProjectStyle(project.id, theme.accentPalette);
          const totalCount = project.taskCount ?? project.tasks.length;
          return (
            <PaletteItem
              key={project.id}
              data-palette-item
              active={index === highlightedIndex}
              icon={<Icon aria-hidden="true" />}
              iconStyle={{ background: color.bg, color: color.fg, boxShadow: "none" }}
              title={project.name}
              meta={project.projectType === "studio" ? "Studio" : "Code"}
              description={`${totalCount} task${totalCount !== 1 ? "s" : ""}`}
              trailing={selectedProject?.id === project.id ? <span className="oui-pal-current">Current</span> : undefined}
              onClick={() => handleSelect(project)}
              onMouseEnter={() => setHighlightedIndex(index)}
            />
          );
        })
      )}
    </OrbitCommandPalette>
  );
}
