import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { CommandDef, KeyBinding } from "../../keyboard";
import {
  commandRegistry,
  contextKeyService,
  effectiveBindings,
  formatKeyDisplay,
  useCommand,
  useContextKey,
  useKeyboardScope,
  parseWhen,
  userKeymapStore,
} from "../../keyboard";
import { OrbitCommandPalette, PaletteEmpty, PaletteItem, PaletteKeys } from "../../orbit/ui/CommandPalette";

/**
 * The Command Palette — Cmd+Shift+P opens a fuzzy-searchable list of
 * every registered command. Differs from grove's existing
 * `CommandPalette` (task switcher) and `TaskCommandPalette` /
 * `ProjectCommandPalette` (resource switchers): those are scoped to
 * navigation. This one shows everything in the catalog so users can
 * trigger any action, including those without a default binding.
 *
 * Mounted once at the app root. Manages its own visibility; the actual
 * trigger comes from the keymap (catalog binding for
 * `palette.command.open`).
 */
export function ActionCommandPalette() {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // While open, push a scope so palette.command.close (Escape) sits on
  // top of the stack. Also expose `paletteOpen` as a context key so
  // catalog when-expressions can gate on it.
  useKeyboardScope("palette", open);
  useContextKey("paletteOpen", open);
  useContextKey("commandSelected", open && highlightedIndex >= 0);

  // Open / close / execute commands wired through useCommand so the
  // user can rebind any of them.
  useCommand("palette.command.open", () => {
    setOpen((v) => !v);
  });

  useCommand(
    "palette.command.close",
    () => {
      setOpen(false);
    },
    { enabled: () => open },
  );

  // Trigger registry / keymap version so the filtered list invalidates
  // when commands are contributed or user bindings change.
  const registryVersion = useSyncExternalStore(
    (cb) => commandRegistry.subscribe(cb),
    () => commandRegistry.listCommands().length,
  );
  void registryVersion;

  const keymapVersion = useSyncExternalStore(
    (cb) => userKeymapStore.subscribe(cb),
    () => userKeymapStore.getVersion(),
  );
  void keymapVersion;

  const visibleCommands = useMemo<CommandDef[]>(() => {
    if (!open) return [];
    const ctx = contextKeyService.getSnapshot();
    const disabled = userKeymapStore.getDisabled();
    const out: CommandDef[] = [];
    for (const cmd of commandRegistry.listCommands()) {
      if (cmd.hidden) continue;
      if (disabled.has(cmd.id)) continue;
      // Filter by when expression (best-effort — palette shows commands
      // currently fireable in this context).
      const whenStr = cmd.defaultWhen;
      if (whenStr) {
        try {
          if (!parseWhen(whenStr)(ctx)) continue;
        } catch {
          // bad expression — leave the command visible
        }
      }
      out.push(cmd);
    }
    return out;
  }, [open]);

  const filtered = useMemo<CommandDef[]>(() => {
    const q = search.trim().toLowerCase();
    if (!q) return visibleCommands;
    return visibleCommands.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q),
    );
  }, [visibleCommands, search]);

  // Reset state on open transition (render-phase pattern).
  const [wasOpen, setWasOpen] = useState(open);
  if (open && !wasOpen) {
    setWasOpen(true);
    setSearch("");
    setHighlightedIndex(0);
  } else if (!open && wasOpen) {
    setWasOpen(false);
  }

  // Clamp highlight when filtered list shrinks.
  if (highlightedIndex >= filtered.length && filtered.length > 0) {
    setHighlightedIndex(0);
  }

  useEffect(() => {
    if (open) {
      const raf = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
  }, [open]);

  const executeAt = (index: number) => {
    const cmd = filtered[index];
    if (!cmd) return;
    setOpen(false);
    // Defer so the palette closes first; otherwise the command might
    // re-open the palette or interact with stale focus.
    requestAnimationFrame(() => commandRegistry.invoke(cmd.id));
  };

  // Execute the highlighted command. Mirrors the Enter key path so the
  // catalog command is marked implemented and rebindable. Removed from
  // the input's local onKeyDown to avoid double-firing under the
  // `palette` keyboard scope.
  useCommand(
    "palette.command.execute",
    () => {
      executeAt(highlightedIndex);
    },
    { enabled: () => open },
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter is handled by the `palette.command.execute` catalog command
    // (registered via useCommand). Removing the local Enter branch
    // prevents a double-fire under the active `palette` scope.
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((i) => Math.max(i - 1, 0));
    }
  };

  // Scroll highlighted row into view.
  useEffect(() => {
    if (!listRef.current) return;
    const item = listRef.current.querySelector<HTMLElement>(
      `[data-index="${highlightedIndex}"]`,
    );
    if (item) item.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex]);

  if (typeof document === "undefined") return null;

  return (
    <OrbitCommandPalette
      open={open}
      onClose={() => setOpen(false)}
      label="Run a command"
      query={search}
      onQueryChange={setSearch}
      placeholder="Search commands…"
      inputRef={inputRef}
      onInputKeyDown={handleKeyDown}
      listRef={listRef}
      scope="Commands"
      zIndex={60}
      hints={[
        { keys: ["↑", "↓"], label: "Navigate" },
        { keys: ["↵"], label: "Run" },
        { keys: ["Esc"], label: "Close" },
      ]}
      footerAside={`${filtered.length} of ${visibleCommands.length}`}
    >
      {filtered.length === 0 ? (
        <PaletteEmpty>No commands match “{search}”</PaletteEmpty>
      ) : (
        filtered.map((cmd, i) => (
          <OrbitPaletteRow
            key={cmd.id}
            index={i}
            cmd={cmd}
            highlighted={i === highlightedIndex}
            onClick={() => executeAt(i)}
            onHover={() => setHighlightedIndex(i)}
          />
        ))
      )}
    </OrbitCommandPalette>
  );
}

interface PaletteRowProps {
  index: number;
  cmd: CommandDef;
  highlighted: boolean;
  onClick: () => void;
  onHover: () => void;
}

function OrbitPaletteRow({ index, cmd, highlighted, onClick, onHover }: PaletteRowProps) {
  const override = userKeymapStore.getOverrides(cmd.id);
  const bindings: KeyBinding[] = effectiveBindings(cmd, override);

  return (
    <PaletteItem
      data-index={index}
      active={highlighted}
      title={cmd.name}
      description={cmd.description ? `${cmd.category} · ${cmd.description}` : cmd.category}
      trailing={bindings.length === 0 ? (
        <span>No binding</span>
      ) : (
        bindings.map((b, i) => <PaletteKeys key={i} keys={[formatKeyDisplay(b.key)]} />)
      )}
      onClick={onClick}
      onMouseMove={onHover}
    />
  );
}

export default ActionCommandPalette;
