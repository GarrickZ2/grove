import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from "react";
import { PanelError } from "../orbit/ui/PanelShell";

/*
 * For parts of the app that starting it doesn't wait for (lazyPages,
 * lazyParts). Each is a file of its own, read when it is first shown or, by
 * preloadParts, once the app is up and quiet, so opening one is instant and
 * an update of Grove in the meantime can't take the file away.
 */

const loads: (() => Promise<unknown>)[] = [];

/** `load` as a component. `quiet` parts take no room when they can't be read. */
export function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>, quiet = false): ComponentType<P> {
  let loaded: ComponentType<object> | null = null;
  const read = async () => (loaded = await load() as ComponentType<object>);
  loads.push(read);
  const Pending = lazy(async () => ({ default: await read() }));
  return function LazyPart(props: P) {
    // One read ahead is drawn at once. Settled on mount: a change would start it over.
    const [Part] = useState<ComponentType<object>>(() => loaded ?? Pending);
    return <PartBoundary quiet={quiet}><Suspense fallback={null}><Part {...props} /></Suspense></PartBoundary>;
  };
}

/** Catches a file that can't be read; any other error goes on up. */
class PartBoundary extends Component<{ quiet: boolean; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!isLoadFailure(error)) throw error;
    if (this.props.quiet) return null;
    return (
      <PanelError title="Couldn't load this part of Grove" onRetry={() => window.location.reload()}>
        Grove may have been updated or gone offline. Trying again reloads it.
      </PanelError>
    );
  }
}

/** How WebKit, Chromium and Firefox word a failed import(), and Vite a stylesheet's. */
function isLoadFailure(error: unknown): boolean {
  return error instanceof Error
    && /importing a module script failed|dynamically imported module|not a valid JavaScript MIME type|unable to preload css/i.test(error.message);
}

let preloading = false;

/** Read every part, one after another, while nothing else is going on. */
export function preloadParts(): void {
  if (preloading) return;
  preloading = true;
  const idle = (then: () => void) => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(then, { timeout: 2000 });
    else window.setTimeout(then, 50);
  };
  const next = (index: number) => {
    if (index < loads.length) idle(() => void loads[index]().catch(() => {}).then(() => next(index + 1)));
  };
  window.setTimeout(() => next(0), 1500);
}
