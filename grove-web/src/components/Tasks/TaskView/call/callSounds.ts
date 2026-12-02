// The two short tones a call makes when it connects and when it ends, drawn
// with Web Audio so there is no sound file to ship.

let context: AudioContext | null = null;

function tone(ctx: AudioContext, frequency: number, at: number, length: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(0.12, at + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

function play(frequencies: number[]) {
  try {
    context ??= new AudioContext();
    const ctx = context;
    void ctx.resume().catch(() => undefined);
    const start = ctx.currentTime + 0.02;
    frequencies.forEach((frequency, index) => tone(ctx, frequency, start + index * 0.11, 0.16));
  } catch {
    // No audio output: the call works the same without its tones.
  }
}

/** Rising: the line is open. */
export const playCallStart = () => play([660, 880]);
/** Falling: the line is closed. */
export const playCallEnd = () => play([880, 587]);
