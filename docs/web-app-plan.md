# Web app: development plan

A server that owns the library, and a web app (installable as a PWA) that every device uses to reach it. It is a new application in `src/Web` that replaces the Electron app. Once it does everything that is still needed, the Electron app is removed.

Status: planned, nothing built. Written 2027-01-02 against 3.0.2.

## 1. Decisions

| Topic | Decision |
|---|---|
| Where it lives | `src/Web`, its own package. Nothing under `src/Application/App/electron` is moved or changed while it is built |
| The Electron app | Obsolete once the web app is done, then deleted. The two are not maintained side by side |
| Who writes the library | The server only. Clients ask it to act; they never touch files |
| Documents | Worked on at the main PC, or on another device through OneDrive. Clients never upload |
| Sign-in | None for now |
| HTTPS | Required for the PWA. Provided by a proxy in front of the server, never by the server itself. A home address, `preach.home.arpa`, with our own certificate authority |
| Hosting | A background app on the main PC, a Mac, first. Nothing in the server may assume that (section 3) |
| API | REST under `/api`, with one server-sent event stream |
| Indexer | The existing `src/Application/Indexer`, run as a subprocess. Used where it is, not copied |

## 2. Shape

```
Browser / PWA ──HTTPS──> proxy ──HTTP──> server ──> library folder (SQLite, Word files)
                                            ├─────> Python indexer
                                            ├─────> Claude
                                            └─────> host adapter (open Word, show in folder)
```

```
src/Web/
  package.json
  server/
    index.js          reads settings, builds the app, listens
    app.js            createApp(deps): routes only, no listening, so tests need no port
    settings.js       environment -> validated settings; the only reader of process.env
    errors.js         thrown error -> HTTP status and body
    events.js         the event stream
    routes/           one file per resource
    hosts/            none.js now; desktop.js later
    core/             copied from the Electron app: db/, library/, chat/, databaseService
  client/             Svelte app, copied from the renderer, with a new lib/api.ts
  deploy/             proxy, container and service examples
tests/web/            server and client tests
```

The server is plain Node (22 or later) with Fastify, in CommonJS like the code it copies. Fastify checks request shapes and can run requests in tests without a port.

### Copying the code

The modules under `src/main/db`, `library`, `chat` and `migration` don't import Electron, so they copy over nearly unchanged. Only `config.js`, `main.js` and `preload.js` depend on it, and those are written new.

The copy is the start of the new code, not a second version to keep in step. It can be changed freely, and nothing checks that the two stay alike. Until the Electron app is removed:

- It gets a fix only if something is badly broken. No new features.
- Its tests keep running in CI, since it still ships.
- Avoid schema migrations. Both apps and the indexer must agree on the version, so a new one would mean releasing the Electron app again.

## 3. Rules that keep it movable

These apply from the first commit. They are what lets the same server run as a background app, in a container or behind IIS.

1. **No Electron, tray or desktop code in `server/`.** Anything that needs a screen goes through the host adapter: `openDocument`, `reveal`, `pickFolder`. The `none` adapter supports nothing, and is the default.
2. **Settings come from the environment**, through `settings.js`:

   | Variable | Meaning |
   |---|---|
   | `PREACHIT_LIBRARY_DIR` | The library folder |
   | `PREACHIT_DATA_DIR` | Chats, settings and logs. Never inside the library |
   | `HOST`, `PORT` | Where to listen. `127.0.0.1` and 4310 by default |
   | `PREACHIT_ORIGIN` | The public address, such as `https://preach.home.arpa` |
   | `PREACHIT_PYTHON` | The Python that runs the indexer |
   | `ANTHROPIC_API_KEY` | Overrides a key saved in settings |
   | `TZ` | The user's time zone. Containers run in UTC, which would make a planned sermon count as preached on the wrong day |

3. **The server speaks plain HTTP** and expects a proxy to add HTTPS.
4. **The client uses relative URLs**, so it also works under a path such as `/preachit/`.
5. **The client asks what is possible.** `GET /api/app` lists capabilities, and the UI hides the rest. It never guesses from the platform.
6. **No absolute server paths in responses**, except on setup screens that need them. Documents are named by sermon id.
7. **Every API request passes one hook**, where sign-in would be added. Today the hook only checks the request's origin.
8. **Clean stop on SIGTERM:** finish the file operation in progress, save the chat, close the database.

### What would still have to change to host it on the internet

- **Sign-in.** It must not be reachable from the internet without it.
- **The files.** Code works on a real folder. A cloud server needs the library on its own disk and another way to get documents in, such as syncing OneDrive through Microsoft Graph. That is new work, kept behind `core/library`.
- **One instance only.** The write lock, running jobs and Inbox undo are in memory, and SQLite needs a local disk, not a network share. In IIS: one worker process and no overlapped recycling. In a container host: one replica.

## 4. HTTPS and the PWA

Browsers only install a PWA, or run its service worker, from HTTPS with a certificate the device trusts, or from `localhost`.

The address is `https://preach.home.arpa`. `home.arpa` is reserved for home networks, so no public authority can issue a certificate for it. We issue our own:

- **Proxy:** Caddy on the main PC, with `tls internal`. It creates a certificate authority once, then issues and renews the site's certificate by itself.
- **Name:** the router or home DNS server points `preach.home.arpa` at the main PC, which needs a fixed address on the network.
- **Each device, once:** install and trust Caddy's root certificate. On an iPhone or iPad that is two steps: install the profile, then turn on full trust for it in the certificate trust settings. Browsers with their own certificate store, such as Firefox, may need it separately.
- **The authority's private key** stays on the main PC and out of the repository and OneDrive. Anyone who has it could impersonate any website to these devices. It needs a backup, or every device must be set up again if it is lost.

Installing on Android with a private certificate is to be tested early: it may give a plain shortcut instead of an installed app.

The address only works at home. Using it elsewhere would need a VPN into the home network, which needs no change to the app.

If trusting the certificate on each device proves a nuisance, the alternative is a name under a public domain we own, with a certificate obtained by DNS challenge. Only the proxy's settings and `PREACHIT_ORIGIN` would change.

**The PWA itself:** a manifest, icons, and a service worker that caches the app's own files. It never caches `/api`. Without a connection the app opens and says it can't reach the server. Offline browsing of the library would be a later feature.

**With no sign-in,** any device on the home network can read everything, and from phase 2 change it. Two cheap protections are included, because any website open in a browser on the network could otherwise send requests to the server:

- Requests whose `Host` isn't the configured address or `localhost` are refused.
- Requests that change something must be JSON and, when they carry an `Origin`, come from the app's own.

## 5. Phases

Each phase has its own branch and PR into `web-app`, which merges to `main` at the end, or earlier if it is useful alone.

| Phase | Result |
|---|---|
| **1. Library browser** | Read-only web app, installable, over HTTPS |
| **2. Editing** | Sermon details, topics and locations, updated live on every client |
| **3. Library work** | Inbox filing, moving, renaming, indexing, backups, settings |
| **4. Ask your library** | Chat over the event stream |
| **5. Main PC app** | For macOS: starts at login, opens Word and folders, chooses the library, has an installer |
| **6. Retire the Electron app** | Nothing left that needs it; source, tests and build removed |
| **7. Other hosting** | Tested container image and IIS instructions, when wanted |

**Using both apps.** Phase 1 is read-only, so it can run beside the Electron app. From phase 2 on, edit and file in one of them at a time: each has its own lock for moving files and indexing. This is left to the user, and the Electron app isn't changed to enforce it.

**Before phase 6,** everything the Electron app does must be in the web app or dropped on purpose. Phases 2 to 5 cover most of it. Still to decide is **Reorganize library**, which copies an older library into the managed structure (open question 1).

Phase 6 then removes `src/Application/App/electron` and its tests, points CI's builds and releases at the web app, and rewrites `CLAUDE.md` and the README. The indexer and its tests stay.

## 6. Phase 1 in detail

**Goal:** from any of your devices, open the installed app, search the library, read a sermon's details and download its document.

**Not in it:** any write, chat, indexing, the Inbox, a tray app, an installer.

### The database is opened read-only

The copied `databaseService` gets a read-only mode, which opens with `readonly: true` and skips `journal_mode`. Phase 1 therefore cannot change the library, and can run beside the Electron app. The check for a file replaced by OneDrive stays. A database of the wrong schema version is reported and not queried.

### Routes

| Route | Existing handler |
|---|---|
| `GET /api/app` | new: version, schema, capabilities, library status |
| `GET /api/health` | new: for a proxy or container; says whether the database is open |
| `GET /api/overview` | `stats:overview` |
| `GET /api/search` | `search:query` |
| `GET /api/sermons`, `/api/sermons/:id` | `sermons:list`, `sermons:detail` |
| `GET /api/sermons/:id/document` | new: the Word file, as a download |
| `GET /api/series` | `series:list` |
| `GET /api/locations` | `locations:list` |
| `GET /api/topics`, `/api/topics/browse` | `topics:list`, `topics:browse` |
| `GET /api/scripture/books` | `scripture:books` |
| `GET /api/scripture/books/:book/chapters` | `scripture:chapters` |
| `GET /api/scripture/books/:book/chapters/:chapter/verses` | `scripture:verses` |
| `GET /api/scripture/passage`, `/api/scripture/parse` | `scripture:passage`, `scripture:parse` |
| `GET /api/events` | new: the event stream |

- **Filters** are the existing `Filters` object, sent as JSON in one `filters` query parameter. Every list, count and search takes the same one, so counts keep matching the lists they link to.
- **Success** returns the data itself. **Failure** returns `{"error": {"code", "message"}}` with a real status: 400 bad request, 404 not found, 409 busy, 503 no database, 500 unexpected. Details of a 500 are logged, not sent.
- **Downloads** use the sermon id only. The resolved path must be inside the library folder and be a Word document, or the answer is 404.
- **Routes are listed explicitly.** Handlers that take a folder path (`layout:suggest`, `layout:preview`) are not exposed.

### Events

`GET /api/events` is a server-sent event stream. Phase 1 has one event, `library-changed`, sent when the database file changes or the day does. Clients re-query on it, and after reconnecting, since they may have missed one. A comment line every 20 seconds keeps proxies from closing it.

### Client

- Copy the renderer, then remove the screens that aren't in phase 1. What remains: Overview, Search, Scriptures, Topics, Sermons, Series, and a small Settings page for the theme.
- Rewrite `lib/api.ts` over `fetch`, keeping the `db` functions the views call. Code that uses `bridge()` directly is changed to use them.
- Keep the theme in the browser. In Electron, the main process sets it.
- **Open document** becomes **Download document**. Editing controls are hidden by capability.
- Build for current Safari as well as Chromium. The renderer targets Chrome 130 only.
- The ⌘1 to ⌘9 shortcuts belong to the browser in a tab, so they are dropped. ⌘K and the rest are checked in each browser.
- Lay out for 360px and up: the sidebar becomes a menu, and list and detail become separate screens. The Electron window is never narrower than 800px, so this is the largest piece of new design.
- Keep the content security policy, sent as a header.
- When the server has a newer version than the page, offer to reload.

### Steps

Each is a commit or small PR that leaves the tests passing.

1. **Package and CI.** Create `src/Web`, add its tests to `tests/run.js` and CI. Narrow the CI check for changes from `src/` to `src/Application`, or every web change would publish a desktop prerelease.
2. **Core.** Copy the query modules, add the read-only mode, and have the schema version test cover the copy too.
3. **Server.** Settings, errors, origin check, routes, document download, events, serving the client, clean stop.
4. **Client on a desktop browser.** Copied, trimmed, working over the new API.
5. **Small screens.** Phone and tablet layout.
6. **PWA and HTTPS.** Manifest, service worker, the Caddy configuration, and instructions in `src/Web/README.md` for the name, the certificate and each kind of device.

### Tests

- **Server:** requests through Fastify's `inject()`, on databases built by the existing fixtures. Every route, including filters, wrong ids, no database and wrong schema.
- **Read-only:** the database file is byte-for-byte the same after every route has been called.
- **Security:** wrong `Host`, foreign `Origin`, a stored path that points outside the library, a stored path to a file that isn't a Word document.
- **Core:** the existing query tests, pointed at the copied modules.
- **Client:** the existing renderer tests for the screens that stay, with `fetch` stubbed.
- **By hand, on a copy of the library:** install on a Mac, on an iPhone or iPad, and on Android if used; restart the server while a client is open; swap the database file while it runs.

### Done when

- The app is installed on the main PC and on one phone or tablet, from `https://preach.home.arpa` with no certificate warning.
- Overview counts, a search and a passage lookup match the Electron app on the same library.
- The same server starts in a plain Linux container with only the variables in section 3 and a mounted library.

The last one is checked in phase 1 although hosting comes later. It is the cheapest proof that nothing depends on the desktop.

## 7. Later phases: settled now

- **Two clients editing one sermon.** `GET` returns an `ETag` made from the editable fields, and `PATCH` must send it back. If the sermon changed meanwhile the answer is 412 and the client shows both versions. No schema change is needed.
- **Long work** (indexing) is a job: `POST` starts it, events report progress, and a client that connects midway can read its state.
- **The write lock** is the existing one. A refused write is a 409 with the existing message.
- **Remote filing** reuses the Inbox code, which already reports entries that are still syncing or open in Word on that PC. It can't see a document open on another device, so the form says to close it first.
- **Which client is at the main PC.** With a proxy on the same machine, every request seems to come from `127.0.0.1`, so the address can't tell. The main PC uses `http://localhost`, and the server offers Open in Word only for that `Host` with no forwarding headers.

## 8. Open questions

1. **Is Reorganize library still needed?** If every library in use is already in the managed structure, it can go with the Electron app. Otherwise it must be brought over before phase 6.
2. **Which devices will be used?** In particular whether any is Android, because of the certificate test in section 4.
