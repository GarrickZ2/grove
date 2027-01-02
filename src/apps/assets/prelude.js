(host, user, folders, access, elevated) => {
  class UserError extends Error {
    constructor(message) { super(message); this.name = "UserError"; }
  }
  const send = (message) => {
    const reply = JSON.parse(host(JSON.stringify(message)));
    if ("error" in reply) throw new Error(reply.error);
    return reply.ok;
  };
  const ask = send;
  const database = (extra) => ({ table: (name) => {
    const ask = (message) => send({ ...message, ...extra });
    return {
    all: (query) => ask({ op: "all", table: name, query }),
    first: (query) => ask({ op: "all", table: name, query: { ...query, limit: 1 } })[0] ?? null,
    get: (id) => ask({ op: "all", table: name, query: { where: { id }, limit: 1 } })[0] ?? null,
    count: (query) => ask({ op: "count", table: name, query }),
    insert: (row) => ask({ op: "insert", table: name, row }),
    update: (id, row) => ask({ op: "update", table: name, id, row }),
    remove: (id) => ask({ op: "remove", table: name, id }),
    };
  } });
  const log = (...values) => {
    ask({ op: "log", text: values.map((v) => typeof v === "string" ? v : JSON.stringify(v) ?? String(v)).join(" ") });
  };
  const base64 = (options) => options?.encoding === "base64";
  globalThis.console = { log, info: log, warn: log, error: log, debug: log };
  return {
    user,
    access,
    UserError,
    log,
    db: database(),
    ...(elevated && { elevated: { db: database({ elevated: true }) } }),
    files: {
      list: (path = "") => ask({ op: "files.list", path }),
      read: (path, options) => ask({ op: "files.read", path, base64: base64(options) }),
      write: (path, content, options) => ask({ op: "files.write", path, content, base64: base64(options) }),
      remove: (path) => ask({ op: "files.remove", path }),
    },
    folders: Object.fromEntries(folders.map((folder) => [folder, {
      list: (path = "") => ask({ op: "folder.list", folder, path }),
      read: (path, options) => ask({ op: "folder.read", folder, path, base64: base64(options) }),
      write: (path, content, options) => ask({ op: "folder.write", folder, path, content, base64: base64(options) }),
      remove: (path) => ask({ op: "folder.remove", folder, path }),
    }])),
    exec: (command, args = [], options = {}) => ask({ op: "exec", command, args, options }),
    job: (id, options = {}) => ask({ op: "job", id, options }),
    fetch: (url, options) => {
      const reply = ask({ op: "fetch", url: String(url), options });
      return {
        status: reply.status,
        ok: reply.status >= 200 && reply.status < 300,
        headers: reply.headers,
        text: () => reply.body,
        json: () => JSON.parse(reply.body),
      };
    },
  };
}
