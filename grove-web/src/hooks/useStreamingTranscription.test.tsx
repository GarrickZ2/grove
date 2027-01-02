import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useStreamingTranscription, type StreamingTranscriptionResult } from "./useStreamingTranscription";

vi.mock("./microphone", () => ({ openMicrophone: async () => ({ getTracks: () => [] }) }));
interface FakeSocket {
  readyState: number;
  sent: unknown[];
  send: (message: unknown) => void;
  close: () => void;
  onopen: () => void;
  onmessage: (event: object) => void;
}
afterEach(() => vi.unstubAllGlobals());

it("keeps the sound from before the connection, and the end too", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const node = { port: {} as { onmessage?: (event: object) => void }, connect() {}, disconnect() {} };
  vi.stubGlobal("AudioWorkletNode", function () { return node; });
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect: () => {} });
    createAnalyser = () => ({ frequencyBinCount: 64, getByteFrequencyData: () => {} });
    createGain = () => ({ gain: {}, connect: () => {} });
  });
  const socket: FakeSocket = { readyState: 0, sent: [], send: (message: unknown) => { socket.sent.push(message); }, close() {}, onopen() {}, onmessage() {} };
  const connected = vi.fn(function () { return socket; });
  vi.stubGlobal("WebSocket", Object.assign(connected, { CONNECTING: 0, OPEN: 1 }));
  const silent = vi.fn();
  let hook: StreamingTranscriptionResult;
  let maxDuration = 0;
  const reached = vi.fn();
  const Probe = () => { hook = useStreamingTranscription({ onSilent: silent, maxDuration, onMaxReached: reached }); return null; };
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  await act(async () => hook.start());

  const hear = (value: number) => node.port.onmessage!({ data: new Float32Array([value]) });
  const said = () => socket.sent.map((message) => typeof message === "string" ? message : new Float32Array(message as ArrayBuffer)[0]);
  // The click of a microphone opening, then a quiet room: nobody is called.
  const click = [.11, .07, .04, .002, .002];
  const room = Array<number>(40).fill(.002);
  await act(async () => [...click, ...room].forEach(hear));
  expect(await act(async () => hook.stop())).toBeNull();
  expect(silent).toHaveBeenCalledTimes(1);
  expect(connected).not.toHaveBeenCalled();

  await act(async () => hook.start());
  const spoken = [...click, .002, .5, .25, .5];
  await act(async () => spoken.forEach(hear));
  expect(connected).toHaveBeenCalledTimes(1);
  let text: Promise<unknown>;
  act(() => { text = hook.stop(); });
  expect(socket.sent).toEqual([]);
  socket.readyState = 1;
  socket.onopen();
  expect(said().map((value) => typeof value === "number" ? Number(value.toFixed(3)) : value)).toEqual([...spoken, '{"type":"flush"}']);
  await act(async () => socket.onmessage({ data: '{"type":"done","full":"hi"}' }));
  expect(await text!).toEqual({ full: "hi", revised: undefined });

  // The limit hands the text over; letting go of the key later adds nothing.
  maxDuration = 1;
  act(() => root.render(<Probe />));
  await act(async () => hook.start());
  await act(async () => spoken.forEach(hear));
  await act(async () => socket.onmessage({ data: '{"type":"update","finalized":["long"],"current":"talk"}' }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1300)));
  await act(async () => socket.onmessage({ data: '{"type":"done","full":"long talk"}' }));
  expect(reached.mock.calls).toEqual([[{ full: "long talk", revised: undefined }]]);
  expect(await act(async () => hook.stop())).toBeNull();
  act(() => root.unmount());
});
