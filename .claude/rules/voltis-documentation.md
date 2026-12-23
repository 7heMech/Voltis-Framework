# Voltis Documentation Rules

Voltis documentation is user-facing documentation.

It is written to:
- teach how to use the framework
- act as a reference for building applications
- guide correct usage patterns
- provide examples for developers and AI tools

It is not internal implementation documentation. Documentation should be written as if it will eventually be published publicly.

It never describes how the framework itself is built, packaged or released. That is for contributors, and lives in these rules and the tickets. A page may say what an installed framework gives an application, such as declaration files for its type-check.

## Documentation location

- All Voltis documentation lives in `packages/voltis-framework/docs`
- Documentation is written in structured markdown files
- It is designed to later be moved into a documentation website

## Documentation structure (Laravel-inspired)

Documentation must follow a structured, multi-section layout similar to Laravel-style docs.

Avoid flat documentation.

Use grouped sections such as:

- Getting Started
- Architecture
- The Basics (or Core Concepts)
- Modules / Features (Http, Routing, Database, etc.)

Example structure:

docs/
  README.md
  getting-started/
  architecture/
  basics/
    routing.md
    middleware.md
    controllers.md
    requests.md
  http/
  database/
  config/
  security/
  server/
  system/
  utilities/
    result.md
    byte-size.md

Each directory represents a section in the documentation.

Each file represents a single focused topic.

### Utility pages

Each public utility in `voltis/utilities` (`Result`, `ByteSize`, …) gets its own focused page under `docs/utilities/`, an entry in the docs index's **Utilities** section, and footer cross-links to its sibling utilities. When a new utility lands (admission criteria live in the architecture rules), its docs page and index entry are part of feature completion like any module page.

## Documentation purpose

Each documentation page should explain:

- what the feature is
- why it exists
- how to use it
- how it fits into the framework
- important behaviour and constraints
- common usage patterns
- example code

Do not document internal implementation details unless they affect usage, it is ok to expose some internal complexity but, only if it would help the end user to use the framework better.

## Code examples (very important)

Documentation should include practical code examples wherever possible.

Examples should:
- demonstrate real usage
- be simple and clear
- reflect actual Voltis API design
- be copy-paste friendly where possible

Code examples are critical for both developers and AI tools.

### API correctness, and verifying TypeScript blocks

**API correctness is non-negotiable.** Partial snippets and pseudo-code are both fine when they make the teaching clearer — examples don't have to be complete to be useful. But every real Voltis symbol an example references must exist, every import path must be correct, and every call shape must match the real signature. Chaining `.status(n)` on something that isn't chainable, importing a class as generic when it isn't, calling a method that doesn't exist — all unacceptable, even in illustrative snippets. The dividing line: a reader must never hit "this API doesn't exist" — but they can absolutely hit "I need to wire up my own `User` type first."

**To catch shape mismatches that eyeballing misses, compile-check any TypeScript code block in `docs/` that contains its own `import` statements and is meant to be standalone:** drop it into a temporary `packages/voltis-framework/src/__doc_check__.ts`, run `bunx tsc --noEmit` from the framework root, delete the file. Stub any userland types (`type User = { id: number };`) inside the check file — the goal is to verify the *Voltis* API surface, not the user's domain. ~30 seconds per snippet. That protocol is for framework-only snippets.

**Userland snippets go through `GeneratedStubTypeChecker` instead** (`packages/voltis-framework/src/modules/Testing/Internal/TypeScript/`). A block written as app code — a repository over `@shared/*` bases, a handler, a controller importing `@modules/*` — neither resolves inside the framework's `src/`, where those aliases do not exist, nor compiles under the framework's stricter settings (`exactOptionalPropertyTypes` is on there, off in an app). Drive the checker from a scratch script outside the repo: key each snippet by its app-relative path (`modules/Blog/Infrastructure/Persistence/PostRepository.ts`), pass the template's `shared/` bases (`packages/create-voltis/template/shared/`) and every other file a snippet imports beside it, and call `new GeneratedStubTypeChecker().check(files)` once for the lot. It writes a temporary project outside the repo, maps `voltis/*` through the framework `package.json`'s `exports` map, reads the template's aliases from its tsconfig, mirrors its compiler settings (with `skipLibCheck` on), and returns tsc's diagnostics verbatim. **Never check a snippet by adding a temporary module under `apps/example-app/modules/`** — module discovery, the AST scanner, `schema:validate` and the e2e build all read that tree.

Skip the check for pseudo-code, fragments without imports, type signatures shown for reference, or any block where the prose makes "this is illustrative, not runnable" obvious. When a block IS a fragment, a one-line leading comment (`// Illustrative — assumes a User entity`) keeps that visible to readers. When a working canonical pattern already exists in the codebase, mirror its shape rather than reinventing.

### Examples follow the app's structure (DDD and MVC)

Every userland example teaches where code goes as much as what it does: a reader copies its file-path comment and its imports along with its body. So every example follows the structure in [`voltis-userland-app-structure.md`](./voltis-userland-app-structure.md) and `docs/architecture/module-structure.md` exactly, however short it is. A compile check does not enforce this: it checks the types, not the layers, so it is read for.

- **The file-path comment names the right layer and folder.** A contract is in `Application/Contracts/`, a DTO in `Application/DTOs/`, a handler in `Application/Actions/<Name>/` or `Application/Queries/<Name>/`, a listener in `Application/Listeners/`, a mail class in `Application/Mail/`, a repository or read model in `Infrastructure/Persistence/`, and a controller in `Interface/Controllers/`.
- **Dependencies point inward.** Code in `Application/` (a handler, listener, job, service or mail class) imports contracts from its own `Application/Contracts/` and never a class from `Infrastructure/`. Code in `Domain/` imports nothing that does IO.
- **Reads go through a read model; writes go through a repository and the unit of work.** Code that only reads, such as a query handler or a listener that needs a user's address, takes a read-model contract (`<Name>ReadModelInterface`) that returns DTOs. Code that changes state stages through a repository contract and calls `this.commit()`. SQL, `db()` and the query builder appear only in `Infrastructure/`, or on the tier-1 path in `Interface/` (a route, controller or command), never in `Application/` or `Domain/`.
- **An example of the pattern shows the whole pattern.** A read model or repository example shows its contract, the DTO it returns and the class that `implements` the contract, each under its own path. A bare `Infrastructure/` class with no contract, or one that hands raw rows with snake_case columns to the application layer, teaches the wrong layering. The mail history page's `MailOutcomeReadModel` was first written that way and had to be redone.
- **Names follow the naming conventions.** Contracts take the `Interface` suffix, DTOs the `DTO` suffix, and a read model is `<Name>ReadModel`, the one place "Model" appears in a class name. A table's rows or an entity are never a `Model` class.
- **Mirror a canonical example before writing a new one:** `OrderSummaryReadModel` and its handler in `module-structure.md` and `core-concepts/application-layer.md`, the repositories in `database/orm/`, and the controllers in `core-concepts/controllers.md`.
- **A fragment without a path comment still keeps its calls in the right layer:** no `db()` inside a handler, and no `Infrastructure/` import in a listener.
- **When sweeping a page,** read every example's path comment and imports against the dependency table in the app-structure rules, then compile it through `GeneratedStubTypeChecker` under that same path.

## Folder trees and diagrams

A folder tree is plain text in a code block tagged `tree`. GitHub shows a code block whose tag it does not know as plain text, so the tree reads as it always has, and the documentation site can find exactly these blocks and show each one as an interactive tree. The text stays the source: a change to it is one line in a diff, and AI tools read it as they read any text. Every tree is written in one format, so that the site's conversion stays simple:

```tree
modules/Orders/
  OrdersModule.ts                   ← discovered at boot; its register() registers
                                      the module's service provider
  Domain/
    Entities/
      Order.ts                      ← the aggregate root
      OrderLine.ts
  Interface/
    Routes/orders.routes.ts
  …                                 ← the folders this page does not need
```

- **Two spaces for each level**, never tabs, and never box-drawing characters (`├──`, `└──`): with them, adding a last item changes the line above it too.
- **A folder ends in `/`.** A folder may share a line with the one file shown in it (`Routes/orders.routes.ts`), but never with two: each file has a line of its own.
- **A note follows `←`.** In one block the notes line up in one column, wide enough for most names. A name longer than that pushes its own note further right, and the other lines stay where they are, so adding a long name changes one line, not the whole block.
- **A note too long for one line continues on the lines below it,** with no `←`, each starting under the note's first word (or further right, to line up with something in the note, such as the text after a method's name).
- **A blank line may separate groups of entries**, such as the files at the root and the first folder.
- **`…` stands for what the tree leaves out**, with a note saying what, when that helps the reader.
- **The main trees are written out in full, never shortened:** the app's top level, `shared/` and a module, folder by folder, on `getting-started/project-structure.md`, and a module with its files on `architecture/module-structure.md`. A page about one topic, such as mail or the queue, shows the part of the tree that topic needs. When a folder moves, every tree that shows it is updated in the same change, so search the docs for the folder's name. The trees in `.claude/rules/voltis-userland-app-structure.md` are the same reference and are updated in that change too: a folder the framework gives a place, optional or not, appears in all of them.

A diagram of how things relate, such as the path a request takes or which layer may import which, is a Mermaid block (a code block tagged `mermaid`). GitHub draws it, and it is still text in a diff. A folder tree is never drawn in Mermaid, since a tree of more than a few folders comes out too large to read, and neither a tree nor a diagram is ever an image, since a change to a picture cannot be read in a diff.

## Writing style

Documentation should be:
- clear
- structured
- practical
- example-driven
- easy to scan

Use:
- headings
- short sections
- bullet points
- code blocks

Avoid:
- long walls of text
- vague explanations
- overly abstract descriptions

## Terminology consistency

- Use consistent terminology across all documentation
- Do not rename the same concept in different places
- Follow Voltis naming conventions exactly

## Never reference list items by position or count

Numbered lists are fine as presentation — but every **reference** to a list item, from anywhere (the same page included), goes by the item's **name or content**, never its position or the list's size:

- ❌ "rule 3's write-natured set", "the second step", "see item 4"
- ✅ "the write-natured set", "the sticky rule", "the validation step"
- ❌ "the four rules above", "this relies on 5 checks" — when referring to a list from elsewhere
- ✅ "the rules above", "the routing rules", "the boot checks"

The rationale: inserting one item renumbers everything after it, so a positional reference silently starts pointing at the **wrong** item — doc rot in its worst form, wrong rather than missing — and a stated count becomes an edit obligation on every addition. A count stated immediately above its own list ("Two guarantees hold:") is the mildest case but carries the same liability; prefer countless intros ("These guarantees hold:") unless the number itself is the point being taught.

This is a prose rule. Tests that deliberately pin counts as drift guards are a different tool doing the opposite job — a pinned count there is supposed to break on additions.

## Related sections at the bottom of every page

Every multi-page documentation topic must end with a `## Related` section listing the most relevant adjacent pages. This is the framework's standard footer pattern — readers reach a page by some path, finish it, and the Related section tells them where to go next without bouncing back to the docs index.

### What to include

- **Sibling pages within the same module** that the reader is likely to consult next. For an Encryption page on AAD, that's `Lockbox`, `Purposes`, `Errors`, `Wire format`.
- **Cross-module pages** when the topic genuinely spans modules — `Result usage` from a `tryDecrypt`-style page, `Exception handling` from a module's `errors.md`, `Production builds` from a deployment-adjacent page.
- **One-line summaries** after each link explaining why a reader would follow it. Bare link lists are a footer; annotated link lists are documentation.

### What NOT to include

- Tutorials, blog posts, or external links.
- Every page in the module. Aim for the 3–6 most relevant — a target, not a cap. A page that genuinely touches more (a deployment checklist that spans every production-relevant setting, a module's `errors.md`, a page several modules meet at) may list more, provided every link still earns its place with a reason a reader would follow it. Trim by relevance, never by count.
- Pages the current page does not actually relate to. The section is curated navigation, not a sitemap.

### Shape

```md
---

## Related

- [The Lockbox facade](./lockbox.md) — every encrypt / decrypt method that accepts `options.aad`.
- [Purposes](./purposes.md) — `forPurpose(...)` is a different binding mechanism, often combined with AAD.
- [Errors — `TamperedPayloadError`](./errors.md#tamperedpayloaderror) — what fires on AAD mismatch.
- [Wire format — AAD construction](./wire-format.md#aad-construction) — exact byte layout.
```

A leading `---` separator above the heading is conventional — it visually anchors the footer.

### When to skip the section

- **Module overview / `index.md` pages** that already contain a full table of contents to the module's pages. The index *is* the navigation; adding a Related section duplicates it.
- **Single-page topics** with no genuine siblings to link to (rare — most topics live in modules with sibling pages).

### Updating Related sections when adding or moving pages

Treat the Related sections as part of the codebase, not as one-time content. When you:

- **Add a new page**: scan the sibling pages and add back-links from any that should now mention the new page. If `errors.md` already lists `aad.md` as related, and you're adding `purposes.md`, `errors.md`'s Related section probably wants to mention `purposes.md` too. A new back-link is added **beside** the existing links, never in place of one — dropping a still-relevant link to keep the list at some length is how a footer loses the page a reader actually needed.
- **Rename or move a page**: grep for the old path across all `## Related` sections and update the references.
- **Delete a page**: same — grep and remove dangling links.

Stale Related sections (broken links, missing back-references to new sibling pages) age the documentation faster than almost anything else. Keep them current as part of any docs change.

## Placeholders and TODOs

Placeholders are allowed.

When a feature is incomplete or not yet implemented:

- clearly mark it using:
  - `TODO:`
  - `Coming soon`
  - `Not yet implemented`

Example:

```md
## Route Caching

TODO: This feature is planned but not yet implemented.
```

## AI guidance for app builders (`agents/`)

`packages/voltis-framework/agents/` is guidance for an AI agent building an app with Voltis: the entry `README.md`, and one rule file per area in `rules/` (`voltis-http.md`, `voltis-database.md` and the rest). It has the docs' audience, an app's builder, and is held to the same standard.

- **It ships with the framework.** The `files` list names `agents`, and an app reads it at `node_modules/voltis/agents/`. The template's `AGENTS.md` points an agent to the entry, and its `CLAUDE.md` imports the entry, which imports each rule file with an `@rules/<file>.md` line. So a release that changes the guidance reaches every app with nothing in the app to update.
- **It changes with the docs.** A change to an API, a convention, a command or a default an app uses updates the guidance in the same change as the docs page it touches.
- **Every file opens by saying what it is,** in the same words (the guard below holds them): guidance for an AI agent building an app, not a rule for working on the framework.
- **About 150 lines a file, never more than 200.** Claude Code loads every file at the start of an app's session. Plain British English, no other framework named, and a feature called not built only where the docs say so.
- **A new rule file** gets its `@rules/<file>.md` line in the entry, with when to read it. Never add one to the template's `CLAUDE.md`, never name a guidance file `CLAUDE.md` or `AGENTS.md`, and never put one under a `.claude/rules/` folder: either would make Claude Code load it in sessions here.
- **Every code example names its path in an app on its first line** (`// modules/Orders/OrdersModule.ts`) and compiles as app code. `System/tests/Unit/AgentGuidanceExamples.test.ts` (slow-gated) checks each file's examples through `GeneratedStubTypeChecker`, with the starter's `shared/`, `bootstrap/` and users table, and, for the app files an example imports but does not show, the stubs in `System/tests/fixtures/agent-guidance-examples/<rule file>/`, at their paths in an app. The framework's `tsconfig.json` leaves that folder out, since its files import `voltis/*` and `@modules/*` as an app's do.
- **What a file names exists.** `System/tests/Unit/AgentGuidance.test.ts` holds that every docs path, `node_modules/voltis/` path, `bun voltis` command, `bun run` script and `voltis/*` import a guidance file names is real, that the entry imports every rule file once, and that each file opens as it should and keeps to the length.

## Behaviour

When generating or refactoring significant Voltis framework code, always consider whether documentation should also be created or updated under `packages/voltis-framework/docs`.

For major work, documentation should be treated as part of completion, not an optional afterthought.

- suggest when documentation may be needed
- avoid aggressively updating documentation during iterative development
- wait for explicit instruction or clear completion signals before updating documentation

### Documentation Index and README Updates

Voltis documentation includes two important navigation files:

1. `README.md` (repository root) — framework entry point
2. `packages/voltis-framework/docs/README.md` — documentation index (table of contents)

These files must stay in sync with the documentation structure.

Note: the framework entry-point README — the docs-sync target — lives at the **repository root**, not under `packages/voltis-framework/`. `packages/voltis-framework/README.md` and `packages/create-voltis/README.md` are the **npm package pages**, which npm shows for each package: short, with what the package is, the `0.x` line, what is needed, how to start, and links. Do **not** mirror the documentation structure into them. Their links are full URLs, to the documentation site for a docs page and into the repository for anything else, since a link relative to the package does not resolve on npm. When a change makes a line of one untrue (a requirement, the command, the address a new app listens on), update it in the same change, and type-check any example that imports, as a docs example is checked.

### Framework README updates

The repository-root `README.md` has a **Documentation** section that holds a short index of the docs: one line per docs section (Database, Mail, Authentication, …), grouped under a few headings, each linking to the section's overview page (its `index.md`), or to the section's heading in `docs/README.md` when it has no overview page, with a few words on what the section covers. It is the short index a reader of the repository sees first; `docs/README.md` stays the full table of contents.

Keep it in step with the docs in the same change:

- **A docs section added, renamed, moved or removed:** add, rename, re-link or remove its line in the README's index.
- **A section's overview page moved, or a heading the index links to renamed:** fix the link.
- **What a section covers changes enough that its line no longer describes it:** update the line. A new page inside an existing section needs no README change unless it changes what the section covers.
- **Every link opens the page on the documentation site.** A page's address is `https://voltis.io/docs/` and its path in the docs folder, without `.md`, `index.md` or `README.md`: `auth/starter-kit.md` is `https://voltis.io/docs/auth/starter-kit`, `auth/index.md` is `https://voltis.io/docs/auth/`, and a heading of `docs/README.md` is `https://voltis.io/docs/#deployment`. These addresses hold the latest release's docs, so a link to a page added since then opens the site's 404 page until the next release.
- **The same addresses are in other files,** which no relative link check covers: the npm package pages, and in the starter template and the example app, the `README.md` files and `AuthSetupGuide.vue`. When a docs page is moved or renamed, search the repository for its address and update each.

The README's **Quick start and feature highlights** section opens with a short list of what the back end and the front end give an app, then shows real API in short snippets. When a change makes a line of that list untrue, or renames or reshapes an API a snippet uses, update it in the same change, and type-check a changed snippet as a docs example is checked (*API correctness, and verifying TypeScript blocks* above).

Do not modify unrelated sections of the README.

### Documentation index updates

The `packages/voltis-framework/docs/README.md` file is the main documentation index.

It must:

- reflect the current structure of the docs directory
- include links to all major sections and topics
- act as a clear table of contents for the framework documentation

When new documentation is added or existing docs are reorganized:

- update this index file
- add links to new pages
- keep section groupings consistent (Getting Started, Architecture, Basics, Modules, etc.)
- a module whose docs grow into nested clusters with their own `index.md` (`docs/database/schema/`, `docs/database/query-builder/`) gets one bullet per cluster here, linking its index — the cluster index is where the cluster's pages are enumerated

### Responsibility rule

When creating or modifying documentation:

- always consider whether the docs index needs updating
- ensure new pages are discoverable from `docs/README.md`
- ensure the root README's documentation index still lists and links every docs section, and its feature highlights still match the API
- if the feature adds a production-relevant env var or secure default (e.g. `APP_ENV`-gated behaviour), consider whether the deployment checklist in `docs/deployment/config-and-env-in-production.md` needs a line

Documentation is not complete unless it is properly linked and discoverable.

### Documentation Timing and Control

IMPORTANT!
Documentation updates should be applied intentionally, not automatically on every change.

### Default behaviour

During active development:
- do not automatically create or update documentation for every code change
- avoid frequent small documentation edits while a feature is still evolving
- documentation may become outdated quickly during iteration
- the developer will ask for documentation updates when they are ready

### Documentation sync mode

Documentation should be created or updated when:
- a feature or module is considered stable
- naming and structure are unlikely to change significantly
- the implementation has reached a meaningful completion point

At this stage, documentation should be updated in a single, coherent pass.

### Completion mindset

Treat documentation as part of feature completion, not part of every incremental change.

A feature is complete when:
- the implementation is stable
- the API is clear
- the documentation has been written or updated accordingly
