# Building a Grove App

An App is a folder that Grove runs. Open windows reload by themselves each time the source works. If it doesn't, they keep showing the last version that did, and `app_status` says what is wrong.

```
source/
├── app.json          name, tables, what it asks to use
├── web/index.html    the page, with any css, js and images beside it
├── server/index.js   backend functions, one ES module
└── CHANGELOG.md      optional, shown on the app's page
```

`source/` is a git repository. Commit after each change that works. Keep `node_modules` and build tools out of it, or build elsewhere and copy the result in. At most 2000 files and 50 MB.

## app.json

```json
{
  "name": "Receipts",
  "description": "Sorts receipts by month and adds them up",
  "tables": {
    "receipts": { "fields": { "shop": "string", "total": "number", "paid": "boolean", "tags": "json?", "note": "string?" } }
  },
  "access": {
    "folders": { "inbox": "~/Documents/Receipts" },
    "network": ["api.frankfurter.dev"]
  }
}
```

- Field types: `string`, `integer`, `number`, `boolean`, `json`. A trailing `?` makes a field optional. Store times as an `integer` of milliseconds.
- Every row also has `id` and `created_at` (milliseconds), filled in by Grove.
- Adding tables and fields is applied at once. Make a field optional when rows already exist: old rows have `null` there. Removing one only hides it; its data stays.
- `access` is optional. The user is asked to allow each folder and host, and is asked again if you change it. Until then, using it throws. Folders are read only, and the home folder or the disk as a whole is refused. Hosts are exact names over HTTPS.

## server/index.js

```js
export default {
  list(ctx, { month }) {
    return ctx.db.table("receipts").all({ where: { month }, orderBy: "created_at", desc: true });
  },
  add(ctx, { shop, total }) {
    if (!(total > 0)) throw new ctx.UserError("Enter an amount above zero");
    return ctx.db.table("receipts").insert({ shop, total, paid: false });
  },
};
```

Each function takes `(ctx, args)` and returns something JSON can hold. It may be `async`. One call is one transaction: if it throws, nothing it wrote to the database is kept. Nothing stays in memory between calls.

| `ctx` | |
|---|---|
| `ctx.db.table(name)` | `.all({ where, orderBy, desc, limit, offset })`, `.first(query)`, `.get(id)`, `.count({ where })`, `.insert(row)` → id, `.update(id, fields)`, `.remove(id)` |
| `ctx.files` | The app's own files: `.list(path)`, `.read(path)`, `.write(path, text)`, `.remove(path)`. Pass `{ encoding: "base64" }` last to read or write binary |
| `ctx.folders.<name>` | An allowed folder: `.list(path)`, `.read(path, { encoding })` |
| `ctx.fetch(url, { method, headers, body, encoding })` | An allowed host. Returns `{ status, ok, headers, text(), json() }`. Redirects are not followed |
| `ctx.log(...)` | Shows in `app_logs`; `console.log` does the same |
| `ctx.UserError` | An error whose message is meant for the user |

All of these return directly, with no `await` needed. `where` compares for equality only, and `all` returns at most 1000 rows; filter further in JavaScript. A list entry is `{ name, isFolder, size, modifiedAt }`. Read files, folders and the network before the first write to `ctx.db` in a call: other calls wait while one is writing.

This is plain JavaScript (ES2023), not Node or a browser: no `require`, npm packages, timers, `process`, `Buffer` or `fetch` outside `ctx`. Bundle a library into the file if you need one.

## The page

```html
<script type="module">
  import { app } from "grove-app";
  async function refresh() { render(await app.call("list", { month: "2026-12" })); }
  app.on("change", refresh);   // the data changed, from any window or from you
  refresh();
</script>
```

- `await app.call(name, args)` rejects with the error's message. Show it to the user.
- `app.open(url)` opens a web page in the user's browser, from a click. Plain `https:` links do so by themselves.
- Use relative paths for your own files (`./style.css`, not `/style.css`).
- The page can load nothing from the internet, so put libraries, fonts and images in `web/`. It has no `localStorage`, cookies or `fetch`: keep state in the database and go through a function. `alert`, `confirm` and `prompt` don't work either; build them into the page.
- Follow light and dark mode. Grove sets `data-theme="light"` or `"dark"` on `<html>`, along with `color-scheme`.
- The window can be any size, down to a phone. The app's name is already in the window's title, and Grove adds nothing around your page.

## Limits

| | |
|---|---|
| One call | 2 seconds of its own time, 64 MB of memory, 5000 operations, 60 seconds in all |
| Holding the database | 0.5 seconds |
| Arguments and results | 16 MB |
| Reading one file or response | 5 MB |
| Database, files | 100 MB, 500 MB |

## Bringing in existing data

The user may have to approve every tool call, so import in as few as you can: not one per table or file.

1. Write one temporary function in `server/index.js` that fills every table and file, with the data in the source next to it or passed as `args`.
2. Make it safe to run again: clear what it fills first, or skip rows that are there.
3. Call it once with `app_run`. About 2000 rows fit in a call; only split when a limit makes you, by size and not by table.
4. Check the counts it returns against the original, then remove the function and its data from the source.

## Trying it

- `app_status` says whether the latest source loads, which functions it found and what the user allowed.
- `app_run` calls a function with real effect on the app's data.
- `app_data` reads or changes rows and files directly.
- `app_logs` shows recent calls with their errors and logs.

The user opens it at `grove://apps/<id>`. Write that link on its own line in your message and it becomes a card with an Open button.
