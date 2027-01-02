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
| Existing libraries | Any folder of sermons can be brought in: the app works out how it is organized, then copies it into the standard library (section 8). The original is never changed |
| Sign-in | None for now |
| HTTPS | Required for the PWA. The server makes its own certificate, as OverWatch Server does, and this can be turned off. A home address: `https://preach.home.arpa:8444` |
| Hosting | A background app on the main PC, a Mac, first. Nothing in the server may assume that (section 3) |
| API | REST under `/api`, with one server-sent event stream |
| Indexer | The existing `src/Application/Indexer`, run as a subprocess. Used where it is, not copied |

## 2. Shape

```
Browser / PWA ──HTTPS──> server ──> library folder (SQLite, Word files)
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
    tls/              the certificate authority and certificate, ported from OverWatch
    routes/           one file per resource
    hosts/            none.js now; desktop.js later
    core/             copied from the Electron app: db/, library/, chat/, databaseService
  client/             Svelte app, copied from the renderer, with a new lib/api.ts
  deploy/             container and service examples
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
   | `PREACHIT_LIBRARY_DIR` | The library folder. Optional: without it, the library chosen in the app and saved in the data folder. When it is set, the app can't switch libraries |
   | `PREACHIT_DATA_DIR` | Chats, settings and logs. Never inside the library |
   | `HOST`, `PORT` | Where plain HTTP listens. `127.0.0.1` and 4310 by default |
   | `PREACHIT_TLS` | `internal`: also serve HTTPS with our own certificate. `off` (the default): a proxy does it |
   | `PREACHIT_TLS_PORT` | Where HTTPS listens, on every network address. 8444 by default |
   | `PREACHIT_HOSTS` | Names and addresses devices may use, main one first. The certificate covers exactly these |
   | `PREACHIT_ORIGIN` | With `PREACHIT_TLS=off`: the public address the proxy serves |
   | `PREACHIT_PYTHON` | The Python that runs the indexer |
   | `ANTHROPIC_API_KEY` | Overrides a key saved in settings |
   | `TZ` | The user's time zone. Containers run in UTC, which would make a planned sermon count as preached on the wrong day |

3. **HTTPS is a separate, optional part.** Routes don't know about it. With `PREACHIT_TLS=off` the server speaks plain HTTP behind IIS, a container host's proxy or Caddy.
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

`home.arpa` is reserved for home networks, so no public authority can issue a certificate for it. The server is its own authority, in the way OverWatch Server already is on the same Mac with an iPad paired to it.

**What is ported** from `src/server` in the OverWatch repository, with its tests: `certificates.ts`, `nameConstraints.ts` and `renewal.ts`. It uses `@peculiar/x509`. Node can't create certificates by itself.

- The server creates an authority once, valid for 10 years, and a server certificate under it that renews by itself.
- **The authority can only vouch for the names in `PREACHIT_HOSTS`.** If its key is stolen, it can't be used to impersonate any other website.
- Its key is in the data folder, readable only by the user running the server, never in the library or OneDrive. A backup of it avoids setting up every device again.
- No `Strict-Transport-Security` header: it would stop a new device getting past the warning to fetch the certificate.

**The address** is `https://preach.home.arpa:8444`. Port 443 on the Mac belongs to the Caddy container that serves the other home sites, and 8443 to OverWatch. The home DNS gets a record for the name, pointing at the Mac's fixed address.

**`PREACHIT_HOSTS` has to be right from the start:** `preach.home.arpa` and the Mac's fixed address. Adding one later makes a new authority, which every device must trust again. Changing the port doesn't.

**Each device, once:**

1. Open `/ca.crt`, going past the browser's warning, and compare the fingerprint with the one in the server's log.
2. Install it and trust it. On an iPhone or iPad that is the profile, and then the switch under **Certificate Trust Settings**.
3. Open the address and install the app.

A `/setup` page explains this for each kind of device. OverWatch's `docs/SERVER.md` has tested wording to start from.

**Already known to work:** OverWatch opened from a Home Screen icon on an iPad, with a certificate made this way.

**Not proven,** so it is tested first (step 2 of phase 1): a service worker, which OverWatch doesn't have. Android isn't used now but may be later. Nothing should rule it out, and it is tested when there is a device: with a private certificate it may give a plain shortcut instead of an installed app.

The address only works at home. Using it elsewhere would need a VPN into the home network, which needs no change to the app.

**Alternative, if the port in the address or a second certificate is a nuisance:** serve it through the existing Caddy, which has port 443 and can be the one authority for all the home sites. That needs only `PREACHIT_TLS=off` and a few lines in its Caddyfile. Its authority isn't limited to our names by default, and Preach It would then depend on that container.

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
| **5. Main PC app** | For macOS: starts at login, opens Word and folders, folder pickers, has an installer |
| **6. Library setup** | Open or create a library, and bring in an existing one from any folder structure |
| **7. Retire the Electron app** | Nothing left that needs it; source, tests and build removed |
| **8. Other hosting** | Tested container image and IIS instructions, when wanted |

**Using both apps.** Phase 1 is read-only, so it can run beside the Electron app. From phase 2 on, edit and file in one of them at a time: each has its own lock for moving files and indexing. This is left to the user, and the Electron app isn't changed to enforce it.

**Until phase 6,** a new library is set up, or an existing one brought in, with the Electron app. The web app then uses the result: both use the same library structure and database. Phase 6 can move earlier if that is a nuisance, with a typed folder path in place of the picker.

**Before phase 7,** everything the Electron app does must be in the web app or dropped on purpose. Phase 7 then removes `src/Application/App/electron` and its tests, points CI's builds and releases at the web app, and rewrites `CLAUDE.md` and the README. The indexer and its tests stay.

## 6. Phase 1 in detail

**Goal:** from any of your devices, open the installed app, search the library, read a sermon's details and download its document.

**Not in it:** any write, chat, indexing, the Inbox, a tray app, an installer.

### The database is opened read-only

The copied `databaseService` gets a read-only mode, which opens with `readonly: true` and skips `journal_mode`. Phase 1 therefore cannot change the library, and can run beside the Electron app. The check for a file replaced by OneDrive stays. A database of the wrong schema version is reported and not queried. So is a library that isn't in the standard structure: the web app browses only managed libraries, and brings others in (section 8).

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
2. **HTTPS and a device test.** Port the certificate code, and serve a one-page app with a manifest and a service worker. On each kind of device that will be used: trust the certificate, install it, and check that the service worker runs and the app opens with the server stopped. Nothing else is built until this works.
3. **Core.** Copy the query modules, add the read-only mode, and have the schema version test cover the copy too.
4. **Server.** Settings, errors, origin check, routes, document download, events, serving the client, clean stop.
5. **Client on a desktop browser.** Copied, trimmed, working over the new API.
6. **Small screens.** Phone and tablet layout.
7. **PWA and setup.** The real manifest, icons and service worker, the `/setup` page, and instructions in `src/Web/README.md`.

### Tests

- **Server:** requests through Fastify's `inject()`, on databases built by the existing fixtures. Every route, including filters, wrong ids, no database and wrong schema.
- **Read-only:** the database file is byte-for-byte the same after every route has been called.
- **Security:** wrong `Host`, foreign `Origin`, a stored path that points outside the library, a stored path to a file that isn't a Word document.
- **Certificates:** OverWatch's tests, ported with the code.
- **Core:** the existing query tests, pointed at the copied modules.
- **Client:** the existing renderer tests for the screens that stay, with `fetch` stubbed.
- **By hand, on a copy of the library:** install on a Mac and on an iPhone or iPad; restart the server while a client is open; swap the database file while it runs.

### Done when

- The app is installed on the main PC and on one phone or tablet, from `https://preach.home.arpa:8444` with no certificate warning.
- Overview counts, a search and a passage lookup match the Electron app on the same library.
- The same server starts in a plain Linux container with only the variables in section 3 and a mounted library.

The last one is checked in phase 1 although hosting comes later. It is the cheapest proof that nothing depends on the desktop.

## 7. Later phases: settled now

- **Two clients editing one sermon.** `GET` returns an `ETag` made from the editable fields, and `PATCH` must send it back. If the sermon changed meanwhile the answer is 412 and the client shows both versions. No schema change is needed.
- **Long work** (indexing) is a job: `POST` starts it, events report progress, and a client that connects midway can read its state.
- **The write lock** is the existing one. A refused write is a 409 with the existing message.
- **Remote filing** reuses the Inbox code, which already reports entries that are still syncing or open in Word on that PC. It can't see a document open on another device, so the form says to close it first.
- **Which client is at the main PC.** It uses `http://localhost:4310`, the plain HTTP listener that other machines can't reach. The server offers Open in Word only there, and only when `PREACHIT_TLS` is `internal`: behind a proxy, every request would seem to be local.

## 8. Bringing in an existing library (phase 6)

**Goal:** point Preach It at a folder of sermons, have it recognize how the folder is organized, check the plan, and end up with a standard library it manages.

The Electron app does this today as **Reorganize library**, and the web app keeps the same behavior. `src/main/migration` and the layout detection in `library-layout.js` and `db/queries/layout.js` don't import Electron, so they are copied with the rest. The work is in the routes, folder choice and progress.

### What the user does

1. **Choose the folder.** Either a folder that was never indexed, or an older Preach It library with its database. An older library keeps its edits, topics and analysis.
2. **Confirm how it is organized** (only for a folder that was never indexed). The app suggests a layout from the folder names, such as location, then year, then series, and shows how real documents would be read by it. The user can correct the layout and see the result again. One layout describes the whole folder: each level has one meaning throughout. Sermons that don't fit it are settled in the review.
3. **Let it read the documents** that aren't in the database yet, with or without Claude. With Claude costs money, so it is always the user's choice.
4. **Review the plan.** Where every sermon and extra file will go, and what needs a decision: a sermon with no year, identical copies, files that belong to no sermon. What isn't decided has a safe answer: a sermon with no year goes to the Inbox, both copies are kept, and unmatched files stay behind.
5. **Choose an empty folder for the new library, and copy.** Every copy is checked against its original. The database goes in last, so the new folder is a whole library or none.
6. **The new library opens.** The old folder is exactly as it was.

It can be stopped at any point and picked up later, also after a restart of the server.

### What changes for the server

- **Routes** under `/api/migration`: read the state, start, set the layout, preview a layout, read documents, read the plan, decide, set the target, copy, stop, go back, discard. Reading and copying are background jobs, with progress as events.
- **Main PC only.** These routes take folder paths, and with no sign-in no other device should be able to name folders on the Mac. They answer only on the `localhost` listener. Other devices show that a library is being set up, and that editing is off meanwhile.
- **Folders** are chosen with the host adapter's `pickFolder`, or by typing the path. macOS may ask for permission to read the folder, and the app has to explain a refusal.
- **The server starts without a library** and shows the setup page, where the choices are open, create, or bring in an existing one.
- **Switching libraries** tells every client, and each goes back to its start page.
- **OneDrive.** Files that are only online must be downloaded to be copied, and the new library needs as much free space again. The plan shows the space needed, and files still syncing are reported before the copy starts, not during it.
- **In a container or behind IIS** there is no main PC and no folder picker. There, phase 8 offers only folders inside one import folder named in the server's settings.

### Tests

- The existing migration, layout and organize tests, pointed at the copied code, with the shared cases in `layout_cases.json`.
- Every kind of layout the app recognizes, brought in from start to finish through the API.
- The old folder is byte-for-byte the same afterwards, also after a stop, a failure and a restart of the server.
- Every migration route is refused on the HTTPS listener.
- By hand: a copy of a real older library, and a folder that was never indexed, on the Mac and in OneDrive.

### Done when

- A folder that was never indexed and an older library with its database have both been brought in, using only the web app.
- Sermon counts, edits and topics match the old library, and the new one can be filed into and indexed.
