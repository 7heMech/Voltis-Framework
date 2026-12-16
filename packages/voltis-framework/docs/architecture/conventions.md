# Framework conventions

The conventions a Voltis app follows, on one page. Some of them the framework relies on: it finds your classes by their file names and exports, and reads configuration only through its own helpers, so breaking one of these fails the boot, a request, or a production build. The rest keep an app laid out the way the docs, the generators and the AI guidance expect, so anyone who knows Voltis can find their way around it. Each section says which kind its conventions are.

## Files and exports

**The framework relies on these.**

- **One class per file, and the file is named after the class.** `CalendarEventRepository` lives in `CalendarEventRepository.ts`.
- **Export a class the framework builds or finds for you.** A module, a controller, a middleware, an exception handler, a console command, a listener, a subscriber, a job and a mail class are each built by the container or found again by a key, so each is exported from its file with `export class`. In a production build, a class with no export is not in the bundle's class registry: a listener fails the boot, a mail class is refused when it is sent, and others fail at their first use with an error naming the class ([Production builds — The export contract](../deployment/production-builds.md#the-export-contract)).
- **Use named exports.** `vite.config.ts` is the one file with a default export, because Vite reads its config from nowhere else.
- **A module's entry is `<Name>Module.ts` in `modules/<Name>/`,** with a class of the same name, or `shared/SharedModule.ts`. The boot finds a module by that path alone, with no registration ([Modules — Auto-Discovery](../core-concepts/modules.md#auto-discovery)).

A controller shows the shape: the definition class is exported, and so is the bound controller that routes refer to.

```typescript
// modules/Calendar/Interface/Controllers/CalendarController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

export class CalendarControllerDefinition extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ events: [] });
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

## Production builds

**The framework relies on these.** A production build shortens class names, so two unrelated classes can end up with the same one.

- **Never use a class's name to look something up or to decide what code does.** `constructor.name` and `SomeClass.name` give a different, shortened value in a build. Use the class itself as the key, or a string you write out.
- **Give a class a static `displayName` where its name should stay readable** in logs and error messages, such as a value object you log or an exception class ([Formatters — Class names in a production build](../logging/formatters.md#class-names-in-a-production-build)).
- **Run `bun run build` before you deploy,** and start the built app once: a missing export or a name lookup shows up there, not in development ([Production builds](../deployment/production-builds.md)).

## Configuration and the environment

**The framework relies on these.**

- **Declare every environment variable in `env.schema.ts`.** It is checked at boot, so a missing or malformed value stops the app before it serves anything ([Configuration — Declaring environment variables](../config/index.md#declaring-environment-variables)).
- **Call `env()` only in `env.schema.ts` and `config/*.ts`.** Anywhere else it throws `EnvAccessError`.
- **Read settings everywhere else with `config()`,** as in `config<string>('app.timezone', 'UTC')` ([Configuration — Reading config at runtime](../config/index.md#reading-config-at-runtime)).
- **Never read `process.env` or `Bun.env`.** A value read that way skips the schema's checks, and a build cannot carry it ([Configuration](../config/index.md#banned-processenv-and-bunenv-in-userland)).
- **Keep every file in `config/`.** Each one is required, and a missing file stops the boot. A module of your own declares its defaults in its `config()` hook, under its own name.

## Imports

**The framework relies on the first two; the rest keep an app readable.**

- **Import the framework through its `voltis/*` paths only,** such as `voltis/http` or `voltis/database` ([Architecture overview — The framework's modules](./overview.md#the-frameworks-modules)). A path into `node_modules/voltis/src/` is not public and can change in any release.
- **Browser code imports `voltis/client` and nothing else from the framework.** The build refuses a server import in a page's code, and the front end's type-check refuses one written `import type` ([What browser code may import](../frontend/browser-and-server-code.md)).
- **Across folders, import through the app's aliases:** `@modules/*`, `@shared/*`, `@config/*`, `@bootstrap/*` and `@app/*`. A relative path is for a file in the same folder ([Project structure — Import aliases](../getting-started/project-structure.md#import-aliases)).

## Layers

**These keep an app readable, and the docs and the AI guidance assume them.**

- **Dependencies point inward.** `Domain/` imports nothing that does IO, and `Application/` depends on its own contracts in `Application/Contracts/`, never on a class in `Infrastructure/`.
- **SQL lives in `Infrastructure/`,** or in a route, controller or command on the tier-1 path, where the interface works on a table directly.
- **In a module with an application layer, a use case that changes state stages through a repository contract and commits;** one that only reads takes a read-model contract, which returns DTOs.

[Module structure](./module-structure.md) has the full rules, with which layer may import which.

## Names

**These keep an app readable.** The generators write files with these names, in these folders.

| Kind | Name | Folder in a module |
|---|---|---|
| Module | `<Name>Module` | the module's root |
| Controller | `<Name>ControllerDefinition`, bound as `<Name>Controller` | `Interface/Controllers/` |
| Middleware | `<Name>Middleware` | `Interface/Middleware/` |
| Request validation | `<Name>Request`, such as `CreateEventRequest` | `Interface/Requests/` |
| Resource | `<Name>Resource` | `Interface/Resources/` |
| View, layout | `<Name>View`, `<Name>Layout` | `Interface/Views/`, `Interface/Views/Layouts/` |
| Console command | `<Name>Command` | `Interface/Commands/` |
| Facade | the service's short name, with no suffix (`Calendar`), and a camelCase helper twin (`calendar()`) | `Interface/Facades/` |
| Exception handler | `<Name>ExceptionHandler`, or `<Name>ControllerExceptionHandler` for one controller | `Interface/Exceptions/`, `Interface/Controllers/Exceptions/` |
| Action and its handler | `<Name>Action`, `<Name>Handler` | `Application/Actions/<Name>/` |
| Query and its handler | `<Name>Query`, `<Name>Handler` | `Application/Queries/<Name>/` |
| Contract | `<Name>Interface`, with no `I` prefix | `Application/Contracts/` |
| DTO | `<Name>DTO` | `Application/DTOs/` |
| Application event | `<Name>Event` | `Application/Events/` |
| Publisher | `<Module>Publisher` | `Application/Events/` |
| Listener, subscriber | named for what it does (`SendWelcomeEmail`), or for its concern (`AccountNotifications`) | `Application/Listeners/` |
| Job | `<Name>Job` | `Application/Jobs/` |
| Mail class, mail view | `<Name>Mail`, `<Name>MailView` | `Application/Mail/`, `Application/Mail/Views/` |
| Application exception | `<Name>Exception`, extending `AppException` | `Application/Exceptions/` |
| Domain event | a past-tense fact with no suffix (`CalendarEventCreated`) | `Domain/Events/` |
| Domain exception | `<Name>Exception`, extending `DomainException` | `Domain/Exceptions/` |
| Repository, read model | `<Name>Repository`, `<Name>ReadModel` | `Infrastructure/Persistence/` |
| Table declaration | `<Name>Table.ts`, exporting a camelCase name over the snake_case table (`calendarEvents` over `calendar_events`) | `Infrastructure/Persistence/Schema/` |
| Service provider | `<Name>ServiceProvider` | `Infrastructure/Providers/` |
| Validation rule | `<Name>Rule` | `Infrastructure/Validation/Rules/` |
| Vue page | PascalCase, with no suffix (`CalendarIndex.vue`) | `resources/pages/` |

`Model` is never a class name: a table's rows and an entity are not models, and the one class with "Model" in its name is a read model ([Domain-driven design and MVC](./ddd-and-mvc.md)).

## Errors

**These keep an app readable.**

- **Throw when a rule is broken.** A business rule extends `DomainException`, and a use case that cannot go ahead extends `AppException`, both from `voltis/exceptions`. Neither imports `voltis/http`: an exception handler turns it into a response ([Domain exceptions](../core-concepts/domain-exceptions.md)).
- **Return a `Result` when failure is an expected outcome** the caller should handle there and then, such as a lookup that may find nothing to act on. Its error is still an exception class ([Result](../utilities/result.md)).

## Spelling

Voltis's own names are British English: `sanitise()`, `normalise()`, `HtmlSanitiser`, `SanitisationPolicy`, `UnauthorisedException`. A name a standard defines keeps the standard's spelling, as in `HttpStatus.UNAUTHORIZED` and the `Authorization` header. Your app can use either spelling for its own names.

---

## Related

- [Architecture overview](./overview.md) — how a Voltis app is laid out, from Bun to your modules, and the order it boots in.
- [Module structure](./module-structure.md) — a module's layers and which may import which.
- [Project structure](../getting-started/project-structure.md) — the whole tree of an app, and its import aliases.
- [Production builds](../deployment/production-builds.md) — what a build changes, and the export contract.
- [Generators](../console/generators.md) — the commands that write a module's files with these names.
- [Configuration](../config/index.md) — `env.schema.ts`, `config/*.ts`, and reading settings at runtime.
