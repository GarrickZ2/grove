import { GroveIcon } from "./GroveIcon";
import { GroveWordmark } from "./GroveWordmark";

interface LogoBrandProps {
  subtitle?: string;
  icon?: React.ReactNode;
}

export function LogoBrand({ subtitle, icon }: LogoBrandProps) {
  const isRemote = typeof window !== "undefined" && !!(window as unknown as Record<string, unknown>).__GROVE_REMOTE__;

  return (
    <div className="flex min-w-0 items-center gap-1 group">
      <div className="relative flex-shrink-0">
        {icon ?? <GroveIcon size={35} shimmer background className="rounded-xl" />}
      </div>

      <div className="flex min-w-0 flex-col items-start">
        {/* GROVE title — vectorized wordmark. The badge sits under it: beside it, a narrow sidebar has no room for its buttons. */}
        <GroveWordmark height={16} />
        {isRemote && (
          <span className="mt-1 px-1 text-[7px] leading-[11px] font-black uppercase tracking-widest rounded bg-[var(--color-highlight)]/10 text-[var(--color-highlight)] border border-[var(--color-highlight)]/20 select-none">
            Remote
          </span>
        )}
        {subtitle && <span className="block max-w-full truncate text-[10px] leading-4 text-[var(--color-text-muted)]">{subtitle}</span>}
      </div>
    </div>
  );
}
