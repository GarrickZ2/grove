// The page's side of a Grove App. The page has no access to Grove itself;
// the window around it carries these messages.
let next = 0;
const waiting = new Map();
const listeners = new Map();

function ask(type, body) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    parent.postMessage({ grove: "app", id, type, ...body }, "*");
  });
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

addEventListener("message", (event) => {
  if (event.source !== parent || event.data?.grove !== "app") return;
  const { id, type, ok, error, name, value } = event.data;
  if (type === "reply") {
    const request = waiting.get(id);
    waiting.delete(id);
    if (!request) return;
    if (error !== undefined) request.reject(new Error(error));
    else request.resolve(ok);
  } else if (type === "event") {
    if (name === "theme") applyTheme(value);
    for (const listener of listeners.get(name) ?? []) listener(value);
  }
});

export const app = {
  /** Run a function from server/index.js. Rejects with the message it threw. */
  call: (name, args = {}) => ask("call", { name, args }),
  /** "change": the app's data changed. "theme": "light" or "dark". Returns a function that stops listening. */
  on(name, listener) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(listener);
    return () => listeners.get(name).delete(listener);
  },
  /** Open a web page in the user's browser. Only from a click. */
  open: (url) => ask("open", { url: String(url) }),
};

// Links out open in the browser; the page itself stays.
addEventListener("click", (event) => {
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!link || event.defaultPrevented || link.hasAttribute("download")) return;
  if (/^(https?:|mailto:)/i.test(link.getAttribute("href"))) {
    event.preventDefault();
    app.open(link.href).catch(() => {});
  }
});

ask("ready", {}).then((state) => applyTheme(state.theme), () => {});
