# Voltis Versions and Dependencies

The versions the framework is built on: the Bun it supports, how a dependency's version is declared and when one is updated, the framework's own version numbers, and how a release is cut.

## Why versions are held tightly

`bun.lock` locks this repository only. An application that installs Voltis resolves the framework's declared versions afresh, so whatever a `package.json` here allows is what a user can end up running, tested or not.

## The Bun version

- **`.bun-version` is the one source.** It holds the one exact Bun the framework is developed, tested and released on. CI reads it directly.
- **Every other copy follows it:** the dev container's build (`docker/Dockerfile`, `docker-compose.yml`, `.env.example.docker`), each `@types/bun` pin and each `engines.bun` range.
- **`System/tests/Unit/BunVersionPins.test.ts` is the guard.** It fails when the suite runs on another Bun, or when a copy disagrees. Change `.bun-version` first and let the guard name the rest.
- **The supported range runs from the pinned version up to the next minor release line** (for example `>=1.4.5 <1.5.0`), declared in `engines.bun` in the framework, `create-voltis`, the template and the example app.
- **The file is this repository's, never an application's.** Which Bun an application installs is its developer's to manage, so the template ships only the `engines.bun` range and a pinned `@types/bun`.
- **An application checks its Bun as it boots** (`System/Runtime/BunVersionRequirement`), against the range the installed framework declares. A Bun below the range is refused with `UnsupportedBunVersionError`. A Bun at or past the range's end boots with a warning, so a newer Bun can be tried early. Commands that run without booting the application are not checked.

### Upgrading Bun

An upgrade is a change of its own, never part of other work:

- Install the new version on macOS and in the dev container.
- Run every tier on both: the type-check, lint, `bun run test:full` and the example app's build smoke.
- **Passing is not the bar.** Read the release notes for every version crossed, and check each change in behaviour against the code it meets.
- **A fix the upgrade needs is done properly,** or done so that it works and is tested, with the proper design filed as a follow-up ticket.
- **What the upgrade leaves to do is filed under one ticket:** the follow-ups, and the new features worth using.

### Facts about Bun are pinned by tests, not by comments

Never write "verified on Bun x.y.z" in a comment, a test title or the docs: nothing fails when it stops being true. Where the framework relies on something Bun does, a test against the real runtime pins it, and the comment states the fact with no version.

TODO: older comments that still carry a version are to be replaced by tests.

## How a dependency's version is declared

A runtime dependency of the framework (`dependencies` in `packages/voltis-framework/package.json`) is declared in one of two ways:

| Declared as | For | Today |
|---|---|---|
| An exact version (`1.2.3`) | A package the framework leans on: it parses outside input, talks to an outside system, does cryptography, or has behaviour the code and tests pin | `pg`, `pg-cursor`, `fast-xml-parser`, `fast-xml-validator`, `fast-xml-builder`, `@noble/ciphers`, `@noble/hashes`, `nodemailer`, `sanitize-html`, `luxon`, `bowser`, `typescript` |
| Patch releases only (`~1.2.3`) | A cosmetic package, which only draws console output | `chalk`, `ora`, `cli-progress`, `listr2`, `figlet`, `@clack/prompts` |

- **A type package for one of those dependencies is a runtime dependency too, and exact** (`@types/pg`, `@types/pg-cursor`, `@types/luxon`, `@types/sanitize-html`, `@types/cli-progress`, `@types/figlet`). An application's type-check reads the framework's declaration files, and those name types from the framework's dependencies, so the type packages are installed with it. `System/tests/Unit/FrameworkTypePackages.test.ts` fails when one is left among the development dependencies.
- When it is unclear which kind a dependency is, it is exact. A cosmetic package may be exact too.
- Never declare a runtime dependency with `^`, `*`, `latest` or any wider range.

The other kinds of dependency:

- **A peer dependency** is a range, since it states what the framework works with (`vite` is `^8.0.0`).
- **`@types/bun`** is exact and equals the Bun version.
- **Type packages and tools used only by this repository's tests and lint** may use ranges, since CI installs from `bun.lock`.
- **The example app** pins its dependencies exactly.

## Updating a dependency

- **Security fixes come first.** When `bun audit` or an advisory names a dependency, the fix is taken and released in a patch.
- **Other updates are taken deliberately, in batches,** usually with a new minor release, so each is tested on every tier and on both platforms before it reaches an app. A patch release takes only security fixes, and the updates a Voltis bug fix needs.
- **`bun audit` must report nothing.** The security workflow (`.github/workflows/security.yml`) runs it on the first of every month, and by hand when asked. With exact versions a user gets a fix only when the framework releases one, so an advisory is acted on when it appears.
- **A security fix takes the smallest version that fixes the problem,** in only the package that has it.
- **An update that needs a change to the framework's code is a decision, not a routine update.** Put the version back and raise what would have to change.
- **Run every tier after an update,** on macOS and Linux.
- **When a dependency the framework leans on moves, check again what its adapter relies on.** `PgClientAdapter` records the facts about `pg` it builds on, and wraps an internal method of `pg-cursor`.

## The published package

- **The repository holds source only.** The package ships its `.ts` source, which Bun runs, and declaration files (`.d.ts`), which an application's type-check reads. The declarations are generated when the package is built, and never committed.
- **The package ships the docs and the AI guidance too,** so an AI agent in an application can read them at `node_modules/voltis/docs` and `node_modules/voltis/agents` (*AI guidance for app builders* in the documentation rules).
- **`bun run build:package` builds the two files that are published** (`release/PackageBuilder`): `voltis` into `packages/voltis-framework/dist/` and `create-voltis` into `packages/create-voltis/dist/`, each folder emptied first. For `voltis`, it packs what the `files` list names, builds the declarations from those files alone and writes the published `package.json`. `create-voltis` ships no declarations, so its `package.json` is published as committed. Beside each file it writes `build-record.json` (`release/PackageBuildRecord`): the commit the file was built from, and whether the package's files or the licence had uncommitted changes.
- **`bun run clean:package` removes the two `dist/` folders,** so no file built from an older commit is left to publish.
- **`create-voltis` keeps the framework's major and minor.** It writes a new app's `voltis` entry as `~<major>.<minor>.0` of its own version, in place of the template's `{{voltisVersion}}`. `create-voltis/tests/PackageManifest.test.ts` holds the two versions together, and `release/tests/CreateVoltisPackage.test.ts` holds the packed starter to the files git tracks.
- **Every file a pack takes must be tracked by git.** A pack takes any file in a folder the `files` list names, so the build refuses one git does not track, naming it (`release/UntrackedFileFinder`). The package is therefore built from a checkout of the repository, with git installed.
- **The committed `package.json` names one source file for each entry point, and no `types` entry.** `release/ReleaseManifest` adds the `types` entries to the published one. Committed, they would send the repository's own type-checks to a declarations folder left behind.
- **`bun run typecheck:declarations`** type-checks the framework's tests against the declarations (*Type checking* in the code-quality rules).
- **`bun run check:release` uses the two files as a developer does** (`release/InstalledAppCheck`): it builds them, makes an app with `create-voltis` from its file and `voltis` from its file, and in that app runs both type-checks, the editor check (`release/EditorDefinitionCheck`, which `release/tests/PackageBuilder.test.ts` shares), `bun run build`, and the built app served in production, answering its pages with no database (`release/ServedStarterCheck`). It needs the network, so no test suite runs it.
- **A release publishes the built files, never a folder.** Each package's `prepublishOnly` script refuses a publish from its folder, and `bun publish <file>` runs no script. Publishing is the maintainer's to do.
- **Every release is tagged on the commit it was built from, as `<package>@<version>`:** `voltis@0.1.4` for the framework, `create-voltis@0.1.1` for the starter's command. When both are released together, that commit carries both tags. A config-missing error links the starter's config file at the framework's tag (`Config/StarterConfigFile`), so a `voltis` release is never left untagged, or its errors link a missing page.
- **`release/` is tooling.** It is not in the `files` list, so it never ships. Its tests are in `release/tests/`.
- **User-facing docs do not describe any of this.** How the framework is built and released is for contributors: these rules, and the tickets.

## TypeScript

`tsc` is the type-checker and builds the declarations, and the `typescript` package stays on TypeScript 6:

- The container's scan and `Console/Manifest/StaticSignatureExtractor.ts` use TypeScript's JavaScript API, which TypeScript 7 does not have yet.
- The front end's type-check is `vue-tsc`, which runs on TypeScript 6.

A checker that follows TypeScript 7, such as `bun check`, is adopted only after it has been tested beside `tsc`.

## The framework's own versions

- **`voltis` follows Semantic Versioning, and is on `0.x`.** A patch release (`0.1.2` to `0.1.3`) fixes and never breaks an app. A minor release (`0.1` to `0.2`) may break one, and its GitHub release notes list what broke and what an app changes. From `1.0.0`, only a major release breaks an app.
- **`create-voltis` keeps the framework's major and minor, and its patch number is its own.** It is released with every new minor of the framework, and on its own when the starter or the command changes.
- **There is no CHANGELOG file here.** What a release changed is in that package's GitHub release, and a `voltis` release also has a post in the documentation site's [changelog](https://voltis.io/docs/changelog/).
- **The versions a new app declares:**
  - `voltis` is written by `create-voltis`, as `~<major>.<minor>.0` (*The published package* above).
  - `vue`, `vue-router`, `vite`, `@vitejs/plugin-vue`, `vue-tsc` and `typescript` are pinned to the exact versions Voltis is tested with, which `docs/frontend/index.md` lists under *Supported versions*. `System/tests/Unit/FrontEndVersionPins.test.ts` holds the starter and the example app to that list, so a change to one of these versions changes the list and both apps together.
  - `@types/bun` is exact and equals the Bun version.

## Cutting a release

Cutting a release is the maintainer's to do. `master` is always releasable: only work ready to ship is merged to it, so every release is cut from it. `bun run release:status` shows what is waiting: for each package, the commits on `master` since its newest release tag that change a file it ships (`release/UnreleasedChangeFinder`), a commit that changes only tests or tooling left out, and whether the file waiting in each `dist/` folder was built from the commit being released, with no uncommitted changes. Given a branch, tag or commit, it reads that instead. In order:

1. **Raise the version** in each package's `package.json` (both, for a new minor), run `bun install` so `bun.lock` follows, and merge it to `master`. A new minor also adds the previous minor's last tag to `previousVersions` in `context7.json`, so an agent asking for that version is served its docs: Context7 indexes `master` as the latest version.
2. **Run `bun run check:release` on `master`,** on macOS and in the Linux container.
3. **When `create-voltis` is released without a new `voltis`,** also make an app from the new `create-voltis` file with no `--voltis`, so it installs `voltis` from npm as a user's app does, and start it with `bun run dev`. `check:release` tests the starter against the framework on `master`, which can hold changes npm does not have yet. A starter that needs one of them is released with a new `voltis`, published first.
4. **Run `bun run release:status`,** which must report each file in the two `dist/` folders as built from `master`, with no uncommitted changes. A file it reports otherwise is built again before anything is published.
5. **Publish the files in the two `dist/` folders,** `voltis` first, each with `bun publish <file>`, then remove them with `bun run clean:package`. Publish from macOS, signed in to npm (`npm whoami` names the account), where npm's two-factor prompt opens in the browser.
6. **Tag the commit `<package>@<version>` and push the tags.** A version is kept as a tag, never a branch. For a `voltis` release, first push its changelog post, `changelog/<version>.md`, to the documentation site's repository: the site leaves the post out until the tag exists, and pushing the tag rebuilds the site with it.
7. **Write a GitHub release for each tag,** with that package's own notes: what it changed, and for a new minor, what broke and what an app changes. The `voltis` release is the one marked latest: tick *Set as the latest release* on it, and leave it unticked on a `create-voltis` release. Unticked on both, GitHub can mark the `create-voltis` release as the latest. A `create-voltis` release's notes also list the versions a new app installs, when they changed.

**When `master` holds work not ready to ship,** the release is cut from the package's last tag instead: a short-lived branch from that tag, with the fix cherry-picked and the version raised, checked, published and tagged from the branch as the steps above do from `master`, then merged back to `master` and deleted. The tag stays, as every version does.
