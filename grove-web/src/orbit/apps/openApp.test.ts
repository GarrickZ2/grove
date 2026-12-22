import { afterEach, expect, it, vi } from "vitest";
import { APP_STARTERS } from "./appStarters";
import { startApp } from "./openApp";

const KEY = "grove-orbit-new-draft-html";
afterEach(() => localStorage.clear());

it("opens New with the message written, replacing a starter nobody edited", () => {
  const navigate = vi.fn();
  window.addEventListener("grove:navigate", navigate, { once: true });
  startApp(APP_STARTERS[0].prompt);
  expect((navigate.mock.calls[0][0] as CustomEvent).detail).toEqual({ route: "new" });
  startApp(APP_STARTERS[1].prompt);
  expect(localStorage.getItem(KEY)).toBe(APP_STARTERS[1].prompt);
});

it("keeps a message the user was writing", () => {
  localStorage.setItem(KEY, "Fix the <b>login</b>");
  startApp(APP_STARTERS[0].prompt);
  expect(localStorage.getItem(KEY)).toBe(`${APP_STARTERS[0].prompt}<br>Fix the <b>login</b>`);
});
