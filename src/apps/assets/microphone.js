export async function enumerateMicrophones(port, allowed) {
  try {
    if (!allowed || !navigator.mediaDevices) {
      port.postMessage({ inputs: [] });
      return;
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter(device => device.kind === "audioinput")
      .map(({ kind, label, deviceId, groupId }) => ({ kind, label, deviceId, groupId }));
    port.postMessage({ inputs });
  } catch (error) {
    port.postMessage({ error: error.name, message: error.message });
  } finally {
    port.close();
  }
}

// Opaque origins cannot request capture. Keep the device in the trusted
// window and send mono samples only to the requesting document's port.
export function captureMicrophone(port, allowed, constraints) {
  let stream;
  let context;
  let closed = false;
  let deadline;
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    stream?.getTracks().forEach(track => track.stop());
    context?.close();
    port.postMessage({ ended: true });
    port.close();
  };
  port.onmessage = ({ data }) => {
    if (data === "stop") return stop();
    clearTimeout(deadline);
    deadline = setTimeout(stop, 10000);
  };
  port.onmessageerror = stop;
  (async () => {
    if (!allowed || !navigator.mediaDevices) throw new DOMException("Microphone unavailable", "NotAllowedError");
    stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    if (closed) return stream.getTracks().forEach(track => track.stop());
    const input = stream.getAudioTracks()[0];
    input.onended = stop;
    context = new AudioContext();
    const processor = context.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = ({ inputBuffer }) => {
      const samples = inputBuffer.getChannelData(0).slice();
      port.postMessage({ samples }, [samples.buffer]);
    };
    context.createMediaStreamSource(stream).connect(processor);
    // The processor's output is silent.
    processor.connect(context.destination);
    await context.resume();
    const { deviceId, groupId } = input.getSettings();
    port.postMessage({ rate: context.sampleRate, label: input.label, deviceId, groupId });
  })().catch(error => {
    if (closed) return;
    port.postMessage({ error: error.name, message: error.message });
    stop();
  });
  return stop;
}
