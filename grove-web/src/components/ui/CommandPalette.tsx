import { useEscapeScope } from "../../keyboard/useEscapeScope";
import { Fragment, useState, useRef, useEffect, useMemo, useCallback } from "react";
import { Link2 } from "lucide-react";
import { isShareLink } from "../../api/shares";
import { openShareLink } from "../Share/shareEvents";
import { useCommandPalette } from "../../context/CommandPaletteContext";
import type { Command } from "../../context/CommandPaletteContext";
import { rankCommands, type CommandUsageMap } from "../../utils/commandPaletteRanking";
import { OrbitCommandPalette, PaletteEmpty, PaletteGroup, PaletteItem, PaletteKeys } from "../../orbit/ui/CommandPalette";

interface CommandGroup {
  key: string;
  category: string;
  commands: Command[];
}

const COMMAND_PALETTE_USAGE_KEY = "grove.command-palette.usage";

export function CommandPalette() {
  const { isOpen, close, getCommands, pageContext } = useCommandPalette();
  useEscapeScope(isOpen, close);
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [usageStats, setUsageStats] = useState<CommandUsageMap>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isKeyboardNav = useRef(false);

  // Build commands lazily — only when palette is open
  const allCommands = useMemo(() => isOpen ? getCommands() : [], [isOpen, getCommands]);

  const filteredCommands = useMemo(() => {
    // A pasted share link opens that shared Task.
    if (isShareLink(searchQuery)) {
      const link = searchQuery.trim();
      return [{ id: "share.open-link", name: "Open shared task", category: "Shared with me", icon: Link2, handler: () => openShareLink(link) }];
    }
    return rankCommands(allCommands, searchQuery, pageContext, usageStats);
  }, [allCommands, searchQuery, pageContext, usageStats]);

  // Keep ranked order intact; only group contiguous runs for headers
  const groups = useMemo(() => {
    const orderedGroups: CommandGroup[] = [];

    for (const cmd of filteredCommands) {
      const lastGroup = orderedGroups[orderedGroups.length - 1];
      if (lastGroup?.category === cmd.category) {
        lastGroup.commands.push(cmd);
      } else {
        orderedGroups.push({
          key: `${cmd.category}-${orderedGroups.length}`,
          category: cmd.category,
          commands: [cmd],
        });
      }
    }

    return orderedGroups;
  }, [filteredCommands]);

  // Flat list for keyboard navigation
  const flatCommands = useMemo(
    () => groups.flatMap((g) => g.commands),
    [groups]
  );

  // Reset state on open transition. Uses the "Adjusting state on prop change"
  // pattern so the reset doesn't sit inside an effect.
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen && !wasOpen) {
    setWasOpen(true);
    setSearchQuery("");
    setHighlightedIndex(0);
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(COMMAND_PALETTE_USAGE_KEY);
    } catch {
      raw = null;
    }
    let parsed: CommandUsageMap = {};
    if (raw) {
      try {
        parsed = JSON.parse(raw) as CommandUsageMap;
      } catch {
        parsed = {};
      }
    }
    setUsageStats(parsed);
  } else if (!isOpen && wasOpen) {
    setWasOpen(false);
  }
  // Focus the input after open transition (ref access lives in an effect).
  useEffect(() => {
    if (isOpen) {
      const raf = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
  }, [isOpen]);

  // Reset highlight on search change. "Adjusting state on prop change"
  // pattern so we don't setState from an effect.
  const [lastSearchQuery, setLastSearchQuery] = useState(searchQuery);
  if (lastSearchQuery !== searchQuery) {
    setLastSearchQuery(searchQuery);
    setHighlightedIndex(0);
  }

  // Scroll highlighted item into view (only on keyboard navigation)
  useEffect(() => {
    if (!isKeyboardNav.current) return;
    isKeyboardNav.current = false;

    const list = listRef.current;
    if (!list) return;
    const items = list.querySelectorAll("[data-cmd-item]");
    const item = items[highlightedIndex] as HTMLElement | undefined;
    if (!item) return;

    const itemTop = item.offsetTop;
    const itemBottom = itemTop + item.offsetHeight;
    const viewTop = list.scrollTop;
    const viewBottom = viewTop + list.clientHeight;
    const edgePadding = 8;

    if (itemTop < viewTop + edgePadding) {
      list.scrollTop = Math.max(itemTop - edgePadding, 0);
      return;
    }

    if (itemBottom > viewBottom - edgePadding) {
      list.scrollTop = itemBottom - list.clientHeight + edgePadding;
    }
  }, [highlightedIndex]);

  const handleSelect = useCallback(
    (cmd: Command) => {
      const nextUsageStats: CommandUsageMap = {
        ...usageStats,
        [cmd.id]: {
          count: (usageStats[cmd.id]?.count ?? 0) + 1,
          lastUsedAt: Date.now(),
        },
      };
      setUsageStats(nextUsageStats);
      try {
        window.localStorage.setItem(COMMAND_PALETTE_USAGE_KEY, JSON.stringify(nextUsageStats));
      } catch {
        // Ignore storage failures and continue to run the command
      }
      close();
      // Defer handler to allow dialog to close first
      requestAnimationFrame(() => cmd.handler());
    },
    [close, usageStats]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Skip during IME composition (e.g. Chinese/Japanese input)
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          isKeyboardNav.current = true;
          setHighlightedIndex((prev) =>
            prev < flatCommands.length - 1 ? prev + 1 : 0
          );
          break;
        case "ArrowUp":
          e.preventDefault();
          isKeyboardNav.current = true;
          setHighlightedIndex((prev) =>
            prev > 0 ? prev - 1 : flatCommands.length - 1
          );
          break;
        case "Enter":
          e.preventDefault();
          if (flatCommands[highlightedIndex]) {
            handleSelect(flatCommands[highlightedIndex]);
          }
          break;
        case "Escape":
          e.preventDefault();
          close();
          break;
      }
    },
    [flatCommands, highlightedIndex, handleSelect, close]
  );

  // Track flat index across groups for highlighting. Precompute the starting
  // flat index of each group so the inner map can derive its own index without
  // mutating a captured counter (Compiler-incompatible).
  const groupStartIndices: number[] = [];
  {
    let acc = 0;
    for (const g of groups) {
      groupStartIndices.push(acc);
      acc += g.commands.length;
    }
  }

  return (
    <OrbitCommandPalette
      open={isOpen}
      onClose={close}
      label="Command palette"
      query={searchQuery}
      onQueryChange={setSearchQuery}
      placeholder="Type a command…"
      inputRef={inputRef}
      onKeyDown={handleKeyDown}
      listRef={listRef}
      hints={[
        { keys: ["↑", "↓"], label: "Navigate" },
        { keys: ["↵"], label: "Select" },
        { keys: ["Esc"], label: "Close" },
      ]}
    >
      {flatCommands.length === 0 ? (
        <PaletteEmpty>No commands found</PaletteEmpty>
      ) : (
        groups.map((group, groupIdx) => (
          <Fragment key={group.key}>
            <PaletteGroup>{group.category}</PaletteGroup>
            {group.commands.map((cmd, cmdIdx) => {
              const idx = groupStartIndices[groupIdx] + cmdIdx;
              const Icon = cmd.icon;
              return (
                <PaletteItem
                  key={cmd.id}
                  data-cmd-item
                  active={idx === highlightedIndex}
                  icon={cmd.iconElement ?? (Icon ? <Icon aria-hidden="true" /> : undefined)}
                  title={cmd.name}
                  trailing={cmd.shortcut ? <PaletteKeys keys={[cmd.shortcut]} /> : undefined}
                  onClick={() => handleSelect(cmd)}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                />
              );
            })}
          </Fragment>
        ))
      )}
    </OrbitCommandPalette>
  );
}
