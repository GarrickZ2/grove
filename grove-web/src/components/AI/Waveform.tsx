import { useEffect, useRef, useState } from "react";
import "./waveform.css";

const BARS = 64;
const SAMPLE_MS = 90;

/** How loud the last few seconds were, newest on the right. `levels` gives 0–255 per frequency band. */
export function Waveform({ live, levels }: { live: boolean; levels: () => Uint8Array | null }) {
  const [{ bars, step }, setWave] = useState(() => ({ bars: Array<number>(BARS).fill(0), step: 0 }));
  const read = useRef(levels);
  useEffect(() => { read.current = levels; });
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      const now = read.current();
      const loud = now?.length ? Math.max(...now) / 255 : 0;
      setWave((wave) => ({ bars: [...wave.bars.slice(1), loud], step: wave.step + 1 }));
    }, SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, [live]);
  return (
    <span className={`voice-wave${live ? "" : " is-still"}`} aria-hidden="true">
      {/* Each new bar slides the row along; a changed name starts the animation over. */}
      <span style={live ? { animation: `voice-wave-${step % 2} ${SAMPLE_MS}ms linear` } : undefined}>
        {bars.map((level, index) => <i key={index} style={{ height: `${Math.max(12, level * 100)}%` }} />)}
      </span>
    </span>
  );
}
