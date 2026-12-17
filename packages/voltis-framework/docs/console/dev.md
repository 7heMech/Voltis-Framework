# `voltis dev`

`voltis dev` is the command to develop with. It starts the app's server and starts it again each time the app's source changes, and for an app with a front end it runs the Vite development server beside it and reloads the open pages once the restarted server is listening.

```bash
bun run dev                          # the app's dev script, which runs bun voltis dev
bun voltis dev --vite-port=5183      # the Vite development server on another port
```

It prints the address to open:

```
The application is at http://127.0.0.1:3000/. The address Vite prints is its own, for the front-end files: open the application's.
```

Open the application's address. The address Vite prints serves the front end's files to the pages, not the pages themselves.

---

## What it runs

- **The server,** started as `<entry> serve` from the app's `main.ts`, so it boots the app as `serve` does, with the same banner and the same logs.
- **The Vite development server,** when the app's root holds a Vite config file (`vite.config.ts`). It serves the front end to the pages and updates a page in place when a browser file changes.

An app with no Vite config file gets the server and its restarts alone, and `dev` says so as it starts:

```
No Vite config file (vite.config.ts) in the application's root, so there is no front end to serve: the server runs alone.
```

Both processes write to the terminal directly. Vite's keyboard shortcuts are off under `dev`, since it reads nothing from the terminal; run Vite by itself to use them.

`dev` never boots the app itself, so it starts even when the app's code would not boot, which is when the next save matters most.

---

## What restarts the server

| Restarts the server | Does not |
| --- | --- |
| A change under `modules/`, `shared/`, `config/`, `bootstrap/` or `public/` | Browser code under `modules/<Name>/resources/` and `shared/resources/`, which Vite updates in the page itself |
| A change to `main.ts`, `env.schema.ts` or `.env` | The front-end build in `public/build/` |
| | A file whose name starts with a dot or ends with `~`, as an editor's swap and backup files do, apart from `public/.well-known/`, which the server serves |

Changes are gathered until none has arrived for a tenth of a second, so one save, or a tool rewriting many files, restarts the server once. A change that arrives while a restart is running causes one more restart, once that one has started the server.

### What a restart is

1. **The server is sent one `SIGTERM`**, which runs its whole [graceful shutdown](../system/shutdown.md): requests in flight are finished first, so a long request or an open stream holds the restart up by as long as the server's drain allows.
2. **It is waited for** for as long as its shutdown may take, then killed if it is still there.
3. **It is started again,** with `Restarting the server...` and, once it is listening, `The server is listening again at …`.
4. **The open pages are reloaded,** when the app has a front end: once the restarted server is listening and the Vite development server is up, `dev` writes a marker file, and Vite's plugin tells each page to reload. A page reloads only if it loads a front-end entry with [`assets()`](../frontend/assets-and-vite.md), since that is what connects it to Vite.

`dev` never sends a server it is restarting a second `SIGTERM`: the server takes a second one as an order to stop at once, abandoning its shutdown.

A restart drops whatever the server kept in memory, as any restart does, such as a value cached in a singleton. What is stored outside the process, a session in the database say, is kept.

### A change to `.env`

A change to `.env` restarts the server, and the restarted server reads the app's env files as they are then. A variable set in the shell keeps its value through every restart, as it does for any process Bun starts:

```bash
APP_URL=http://127.0.0.1:3000 bun voltis dev
```

Every server this `dev` starts uses that `APP_URL`, whatever `.env` says, and reads every other variable from the env files as they stand when it starts.

- **How it works.** Bun reads the env files into `dev` as it starts, and a process Bun starts reads them only for a variable its environment does not already hold. So `dev` starts the server and Vite without the values it read from the files, and each server reads them itself. To tell those values apart from the shell's, `dev` asks Bun once, as it starts, what the files set.
- **A value that names another variable,** such as `DATA_PATH=${HOME}/data`, is read for that check with no other variable set, so it reads differently there, and the server keeps the value it had when `dev` started. Start `dev` again after changing one.
- **Only `.env` restarts the server.** A change to another env file Bun reads, such as `.env.local`, applies at the next restart.
- **When the files cannot be read** for that check, `dev` says why as it starts, and the server keeps the values `dev` read as it started: a change to `.env` still restarts the server, and applies once `dev` is started again.

---

## Errors while developing

**A server that fails to boot** is left stopped, with its error on the terminal, and the next save starts it again. A syntax error, or a name declared twice, shows where it is:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Voltis · Fatal error during application boot
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  Unexpected ;

  at <app>/modules/Greeting/GreetingModule.ts:3:42

  3 |     public render() { return this.value +; }
    |                                          ^
```

A long line, such as a line of a bundled file, is cut to the code around the marker.

**An error in browser code** is Vite's: it is printed on the terminal and shown over the page, and the server is not restarted.

**A server that stops by itself,** without a change, is reported and left stopped until the next change starts it.

**Vite stopping ends `dev`,** with the server, since the pages would point at a development server that is gone. When Vite fails because its port is in use, `dev` says to start again with `--vite-port`.

---

## Stopping

- **`Ctrl+C`** stops both. A terminal sends the interrupt to the server and Vite as well as to `dev`, so `dev` waits for both to finish and sends them nothing more, unless one is still running once its wait is over.
- **A second `Ctrl+C`** reaches the server directly, as its second signal, so it stops at once. The same happens when `Ctrl+C` is pressed while a restart is waiting for a request to finish, since the restart has already sent the server its `SIGTERM`.
- **Closing the terminal** stops both, as `Ctrl+C` does.
- **A signal sent to `dev`'s process alone** behaves by its kind. A `SIGTERM` (a plain `kill`) or a `SIGHUP` is passed on to the server and Vite at once. A `SIGINT` (`kill -INT`) is taken for a terminal's `Ctrl+C`, which the two would have received themselves, so `dev` waits for as long as the server's shutdown may take before sending it `SIGTERM`.

`dev` ends with exit code `0` once it was asked to stop and both processes have gone, and `1` when it could not start, Vite ended, its lock was lost, or a process could not be stopped.

---

## One `dev` per app

One `dev` runs from an app's directory at a time. It holds a lock, `storage/framework/dev.pid`, and refuses to start while another `dev` holds it, or while a server started with `serve` or `server:start` runs from the same directory:

```
Another 'voltis dev' (pid 41207) already runs from this directory. Stop it first, with Ctrl+C in its terminal.
```

A lock left by a `dev` that was killed is taken over, with a warning that the killed run's server or Vite may still be running. If the next start fails because a port is in use, stop them first: the server with `bun voltis server:stop`, and Vite by ending its process.

### Leave `storage/framework` alone while it runs

`storage/framework` holds the files a run works through: its lock, the server's process id and status, and the address pages load the front end from. `dev` checks its lock every second, and when the lock is gone or names another process, it stops, and stops the server and Vite with it:

```
The folder '<app>/storage/framework' was removed while 'voltis dev' was running. The folder storage/framework holds the files this run works through: its lock, the server's process id and status, and the address pages load the front end from. 'voltis dev' cannot carry on without them, so it stops, and stops the server with it. Start 'voltis dev' again, which writes the files afresh. While it runs, leave storage/framework as it is: stop 'voltis dev' first to clear anything there.
```

The first sentence says what happened: the folder was removed, the lock alone was removed, another process wrote the lock, or the lock can no longer be read. To clear the app's logs while `dev` runs, delete the files under `storage/logs/` only.

---

## Queue workers

`dev` starts no queue worker and restarts none. A worker started with `queue:work` or `queue:start` keeps the code it loaded until it is restarted, so restart it after changing a job: stop it and start it again, or `bun voltis queue:restart` for workers the supervisor runs. On the `sync` connection, jobs run inside the server, so the restart covers them. See [Workers](../queue/workers.md).

---

## In a container, and on macOS

`dev` runs on Ubuntu Linux and on macOS, in a container or on the machine itself.

- **The address.** `app.url` (`APP_URL`) is the address the browser uses to reach the app, so it differs between environments: in a container, the address the host reaches it at; on a Mac, the Mac's own. The framework never reads the address from a request's `Host` header, which a client chooses, so `APP_URL` is set for each environment. A value set in the environment wins over `.env`, so one `.env` serves the environment used most, and the other runs as:

  ```bash
  APP_URL=http://127.0.0.1:3000 bun voltis dev --vite-port=5183
  ```

- **`--vite-port`** gives the Vite development server a port of its own, a whole number from 1 to 65535, when the one the Vite config names (5173 unless it names another) is taken, as it is on a Mac while a container that publishes it runs. A value that is not a port is refused before anything starts.
- **In a container:** `APP_HOSTNAME=0.0.0.0`, so the server listens beyond the container, both ports published, and `server: { host: true }` in `vite.config.ts`, which the template has commented out. Turning it on also opens Vite's development server to the local network. A change that only touches a file's modification time does not cross a file share into a container, so `touch` alone may not restart the server there.
- **A tree shared by two platforms.** When a host and a container share one `node_modules`, install on both: Vite ships a native package per platform, and an install fetches only its own. Run `bun install` on the host and again in the container, and both once more after a Vite upgrade. Without the Linux package, `vite build` in the container fails with *"Cannot find native binding"*.

---

## What `dev` is not for

`dev` is the recommended way to develop an app and to try it as you work: it watches the app's source and restarts the server on each change. It runs the app from its source, so it needs `main.ts`, and refuses to start without it. Its only option is `--vite-port`.

It is not for production. There, the recommended way is to build the app with `bun voltis build` and run the bundle, `bun dist/main.compiled.js`: one file holding the server and the framework, which starts without reading the app's source ([Running your app — In production](../getting-started/running-your-app.md#in-production)).

When a build does not suit a deploy, a production server can also run the source by hand, with `bun voltis serve` or `bun main.ts`: the server `dev` runs, once, with nothing watched and no restarts, and only the front end built, with `bunx vite build` ([Running the source instead](../getting-started/running-your-app.md#running-the-source-instead)).

---

## Related

- [Running your app](../getting-started/running-your-app.md) — developing with `dev`, and running the app in production.
- [Environment variables](../config/env.md) — the env files Bun reads, which a restarted server reads afresh.
- [Serve and production](./serve-and-production.md) — `voltis serve`, which `dev` starts, and what `Ctrl+C` does to a server.
- [Assets and Vite](../frontend/assets-and-vite.md) — the Vite config, `assets()`, and the development server's address in the content security policy.
- [Graceful shutdown](../system/shutdown.md) — what a restart's `SIGTERM` runs.
- [Detached server management](./detached-server.md) — `server:start` and `server:stop`, which `dev` refuses to run beside, and the files in `storage/framework`.
- [Workers](../queue/workers.md) — restarting queue workers, which `dev` leaves alone.
