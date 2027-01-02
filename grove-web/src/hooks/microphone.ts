/** Opens the microphone, or fails with words a person can act on. */
export async function openMicrophone(): Promise<MediaStream> {
  // Browsers leave this out on pages served over plain HTTP.
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("The microphone needs an HTTPS connection to Grove");
  try {
    // Echo cancellation makes macOS set up the sound output anew, which cuts
    // music off for a second. Nothing is played back while recording.
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false } });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name === "NotAllowedError") throw new Error("Microphone access is off for Grove");
    if (name === "NotFoundError") throw new Error("No microphone found");
    throw err;
  }
}

/** Safari records WebM only since 18.4; before that it has MP4. */
export function recordingType(): string {
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type)) ?? "audio/webm";
}
