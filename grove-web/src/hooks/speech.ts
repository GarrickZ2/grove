/** What the gate is fed: one loudness per 50 ms of sound. */
export const FRAME_MS = 50;
/** Opening a microphone makes a loud click of up to 200 ms. */
const CLICK_FRAMES = 5;
/** This long above the room's noise is speech; a key press is shorter. */
const SPEECH_FRAMES = 3;
const QUIETEST_SPEECH = 0.004;
/** Louder than this is speech in any room, also when it never pauses for the noise to show. */
const SURELY_SPEECH = 0.012;

export function loudness(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

/**
 * Tells whether anyone has spoken, so that a recording started by accident
 * goes to no speech service. Leans toward yes: sending silence costs little,
 * dropping words costs the words.
 */
export function createSpeechGate() {
  let skip = CLICK_FRAMES;
  let streak = 0;
  let heard = false;
  const recent: number[] = [];
  return {
    hear(level: number): boolean {
      if (heard || level === 0) return heard;
      if (skip > 0) {
        skip -= 1;
        return false;
      }
      recent.push(level);
      if (recent.length > 200) recent.shift();
      const noise = [...recent].sort((a, b) => a - b)[Math.floor(recent.length / 5)];
      streak = level >= Math.min(SURELY_SPEECH, Math.max(QUIETEST_SPEECH, noise * 3)) ? streak + 1 : 0;
      heard = streak >= SPEECH_FRAMES;
      return heard;
    },
    /** Sound was measured, and none of it was speech. */
    silent: () => !heard && recent.length > 0,
  };
}
