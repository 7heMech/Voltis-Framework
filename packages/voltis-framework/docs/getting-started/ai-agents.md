# Building with AI agents

Voltis ships guidance for AI coding agents, so an agent that has never seen Voltis builds an app the way Voltis means it to be built: in the right layer, through the framework's own APIs, and checked against the docs of the version the app has installed. A new app is set up to use it from its first run.

---

## What a new app carries

```tree
my-app/
  AGENTS.md                 ← read by every agent: where Voltis's guidance is, and the app's own notes
  CLAUDE.md                 ← Claude Code's entry: loads AGENTS.md and Voltis's guidance
  node_modules/
    voltis/
      agents/
        README.md           ← the entry: the app on one screen, the commands, how to look
                              things up, and a line for each rule file
        rules/              ← one rule file per area of Voltis
      docs/                 ← these docs, for the installed version
```

- **`AGENTS.md`** tells an agent to read `node_modules/voltis/agents/README.md` before it works in the app, and holds a section for notes about your app: what it does, and the conventions it adds to Voltis's own.
- **The entry, `agents/README.md`,** gives the app's layout, the commands, the habits from other frameworks that do not apply to Voltis, where to look things up, and the checks to run before a task is done.
- **The rule files,** in `agents/rules/`, cover one area each: the app's structure, the domain model, the application layer, the container and facades, HTTP, the database, events, jobs and mail, sign-in and sessions, the front end, config and the console, security, and testing. Each holds the patterns an app needs most, with examples, and names the docs pages that hold the rest.

---

## The guidance updates with Voltis

The guidance is part of the `voltis` package, not a copy in your app. `bun update voltis`, or a move to a new minor release, brings the guidance and the docs for the version installed, so an agent never reads advice for an API the app does not have. `AGENTS.md` and `CLAUDE.md` only point to it, and need no change when the app upgrades.

The guidance is a summary. Where it and the docs or the framework's source ever differ, the docs and the source are right, and the guidance tells the agent so.

---

## How each tool picks it up

- **Claude Code** reads `CLAUDE.md` at the start of a session. The app's `CLAUDE.md` imports `AGENTS.md` and the entry, and the entry imports every rule file, so a session starts with all of it loaded. Before `bun install` has run, the guidance is not there yet, and the session starts without it.
- **Other agents** read `AGENTS.md`, which sends them to the entry, and the entry lists each rule file with when to read it.
- **Any agent** can search the docs in `node_modules/voltis/docs/`, whose `README.md` is the index, and read the framework's source in `node_modules/voltis/src/`: each `voltis/<entry>` import is a module's `main.ts` there.
- **Context7,** for a tool that has it, serves the Voltis docs too. Its copy follows the repository, so the docs in `node_modules` stay the exact match for the version installed.

---

## Your app's own guidance

What an agent should know about your app, as opposed to Voltis, is yours to write, and nothing Voltis ships overwrites it:

- **In `AGENTS.md`,** under *This app*: what the app does, its own conventions, and anything an agent should know before changing it.
- **In your own rule files,** for Claude Code: a `.claude/rules/` folder in the app, whose files load with the rest at the start of a session.

Leave Voltis's guidance in `node_modules`. A copy in the app would not update with the framework.

---

## Coming soon

The guidance is the first part of Voltis's support for AI agents. Planned after it:

- **Agent skills:** instructions an agent follows, step by step, for a common task.
- **An MCP server,** through which an agent asks Voltis directly rather than reading its files.

---

## Related

- [Installation](./installation.md) — making an app, and what it carries.
- [Project structure](./project-structure.md) — every folder and file a new app holds.
- [Domain-driven design and MVC](../architecture/ddd-and-mvc.md) — the ideas the guidance's structure rules come from.
- [Staying secure](../security/staying-secure.md) — the tips the guidance's security checklist is built from.
