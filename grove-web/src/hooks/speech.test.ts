import { expect, it } from "vitest";
import { createSpeechGate } from "./speech";

const CLICK = [.11, .07, .04, .002, .002];
const listen = (levels: number[]) => {
  const gate = createSpeechGate();
  levels.forEach((level) => gate.hear(level));
  return gate;
};
const room = (length: number, level = .0025) => Array.from({ length }, (_, index) => level * (index % 3 ? 1 : 1.6));

it("takes a quiet room, the microphone's click and a key press for silence", () => {
  expect(listen([...CLICK, ...room(60)]).silent()).toBe(true);
  expect(listen([...CLICK, ...room(20), .2, .1, ...room(20)]).silent()).toBe(true);
});

it("hears speech: at once, soft in a quiet room, or over a loud one", () => {
  expect(listen([...CLICK, .05, .06, .04]).silent()).toBe(false);
  expect(listen([...CLICK, ...room(20, .001), .006, .007, .006]).silent()).toBe(false);
  expect(listen([...CLICK, ...room(20, .008), .03, .04, .03]).silent()).toBe(false);
});

it("doesn't judge what it couldn't measure", () => {
  expect(listen(Array(100).fill(0)).silent()).toBe(false);
});
