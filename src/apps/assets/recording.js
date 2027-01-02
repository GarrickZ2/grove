// Rebuild a recordable stream inside the sandbox without exposing the device.
(() => {
  const devices = navigator.mediaDevices;
  if (!devices) return;
  devices.enumerateDevices = () => new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      port1.close();
      if (data.error) return reject(new DOMException(data.message, data.error));
      resolve(data.inputs.map(input => ({ ...input, toJSON: () => ({ ...input }) })));
    };
    parent.postMessage({ grove: "app", type: "microphoneDevices", id: 0 }, "*", [port2]);
  });
  const original = devices.getUserMedia.bind(devices);
  devices.getUserMedia = constraints => {
    if (!constraints?.audio || constraints.video) return original(constraints);
    const { port1, port2 } = new MessageChannel();
    const context = new AudioContext();
    const output = context.createMediaStreamDestination();
    const track = output.stream.getAudioTracks()[0];
    const stop = track.stop.bind(track);
    const timer = setInterval(() => port1.postMessage("alive"), 2000);
    let stopped = false;
    track.stop = () => {
      if (stopped) return;
      stopped = true;
      removeEventListener("pagehide", track.stop);
      clearInterval(timer);
      port1.postMessage("stop");
      port1.close();
      stop();
      context.close();
    };
    addEventListener("pagehide", track.stop, { once: true });
    let next = 0;
    let rate;
    return new Promise((resolve, reject) => {
      port1.onmessage = ({ data }) => {
        if (data.error || data.ended) {
          track.stop();
          reject(new DOMException(data.message, data.error || "AbortError"));
        } else if (data.rate) {
          rate = data.rate;
          const settings = track.getSettings.bind(track);
          Object.defineProperty(track, "label", { value: data.label });
          track.getSettings = () => ({
            ...settings(),
            deviceId: data.deviceId,
            groupId: data.groupId,
          });
          context.resume().then(() => resolve(output.stream), error => {
            track.stop();
            reject(error);
          });
          next = context.currentTime + 0.06;
        } else if (next && data.samples) {
          const buffer = context.createBuffer(1, data.samples.length, rate);
          buffer.copyToChannel(data.samples, 0);
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(output);
          next = Math.max(next, context.currentTime);
          source.start(next);
          next += buffer.duration;
        }
      };
      parent.postMessage({ grove: "app", type: "microphone", id: 0, args: constraints.audio }, "*", [port2]);
    });
  };
})();
