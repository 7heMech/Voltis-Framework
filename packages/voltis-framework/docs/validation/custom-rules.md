# Custom rules

For domain-specific validation that isn't covered by the built-in rules, you can register a named custom rule and reference it in any schema. Custom rules are **classes** resolved through the DI container, so they can constructor-inject framework services (a database connection, a mailer, etc.) the way any other userland class does.

The chain-time API is `.rule(name, parameters?)`:

```typescript
v.string().required().rule('postcode', { country: 'GB' });
```

A value that must be unique in, or already exist in, a text, uuid or integer column of a `table()` declaration needs no custom rule: the built-in `.unique(column)` and `.exists(column)` check it — see [Database rules](./database-rules.md).

---

## Defining a rule class

A custom rule implements the `ValidationRule` interface. Required: `name` and `validate(value, context)`. Optional: `configure(parameters)` (called with the per-call params from the chain method) and `placeholders()` (provides `:placeholder` values for the failure message).

```typescript
// modules/Shipping/Infrastructure/Validation/Rules/PostcodeRule.ts
import type { RuleResult, ValidationContext, ValidationRule } from 'voltis/validation';
import { PostcodeDirectory } from '@modules/Shipping/Infrastructure/Services/PostcodeDirectory';

type PostcodeParameters = { country?: string };

export class PostcodeRule implements ValidationRule<string>
{
    public readonly name: string = 'postcode';
    private parameters: PostcodeParameters = {};

    public constructor(private readonly postcodes: PostcodeDirectory)
    {
        // DI: any service registered on the container can be injected here.
    }

    public configure(parameters: Record<string, unknown>): void
    {
        this.parameters = parameters as PostcodeParameters;
    }

    public placeholders(): Record<string, unknown>
    {
        return { country: this.country() };
    }

    public async validate(value: string, _context: ValidationContext): Promise<RuleResult>
    {
        const isDeliverable = await this.postcodes.isDeliverable(value, this.country());

        return isDeliverable ? true : 'We cannot deliver to that :country postcode.';
    }

    private country(): string
    {
        return this.parameters.country ?? 'GB';
    }
}
```

Key points:

- `name` is the rule's message key: `messages()` overrides its failure as `<field>.<name>`. `.rule(name, params)` finds the rule by the name it was registered under, so keep the two the same.
- The **constructor** receives DI dependencies — anything bound on the framework's `ServiceContainer` is injectable, request-scoped services included: they resolve to the current request's instance. The rule class itself is built for every use and is never registered as a singleton or request-scoped — see [Rule lifetimes and request data](#rule-lifetimes-and-request-data).
- `configure(parameters)` is called by the framework after the rule is resolved, passing the chain-time parameters. Store them on instance fields for `validate()` to read.
- `validate(value, context)` returns `true` (pass), a string (failure message), or a `Promise` resolving to either. Async rules compose naturally — the whole validation pipeline awaits.
- `placeholders()` is optional; values returned here are substituted into the failure message beside `:attribute` — so the message above renders `We cannot deliver to that GB postcode.`

### Where rule classes live

By convention, custom rules live alongside the module that owns them, inside the `Infrastructure` layer:

```tree
modules/
  Shipping/
    Infrastructure/
      Validation/
        Rules/
          PostcodeRule.ts
          VatNumberRule.ts
```

App-wide rules (used across multiple modules) live in `shared/Infrastructure/Validation/Rules/`.

The `Infrastructure` layer is the natural home because most non-trivial custom rules depend on infrastructure-layer services (address lookups, storage, third-party APIs).

---

## Registering a rule

There are two ways to register a rule's name on the framework's global `RuleRegistry`.

### Service provider (recommended for production code)

Register the rule's name on the `RuleRegistry` from the module's service provider — there's nothing to bind on the container, since concrete classes auto-resolve via Voltis's AST-built dependency map:

```typescript
// modules/Shipping/Infrastructure/Providers/ShippingServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { RuleRegistry } from 'voltis/validation';
import { PostcodeRule } from '@modules/Shipping/Infrastructure/Validation/Rules/PostcodeRule';

export class ShippingServiceProvider extends ServiceProvider
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the rule and its dependencies auto-resolve.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const registry = await container.resolve<RuleRegistry>('RuleRegistry');
        registry.register('postcode', PostcodeRule);
    }
}
```

`boot()` runs after every module has registered its bindings, so the `RuleRegistry` singleton is guaranteed to exist by the time you reach for it.

#### Why no `container.bind(PostcodeRule)` call?

Voltis builds a type-dependency map from the TypeScript AST at boot time. Concrete classes — including custom rules and their constructor dependencies (`PostcodeDirectory`, etc.) — are auto-resolved from that map without an explicit binding. `container.bind(...)` is reserved for **interface → concrete** mappings, where the framework can't otherwise tell which implementation an interface name should resolve to.

If a rule constructor-injects an interface (e.g. `PostcodeDirectoryInterface`, a contract in the module's `Application/Contracts/`), bind that interface to its implementation in the same service provider's `register()`, which is where a module binds its contracts (see [Module structure](../architecture/module-structure.md)):

```typescript
// Illustrative — the register() of ShippingServiceProvider, above
public register(container: ServiceContainer): void
{
    container.bind('PostcodeDirectoryInterface', PostcodeDirectory);
}
```

The rule itself still doesn't need binding — the auto-resolution will pick it up. Keep it that way: a rule class registered as a singleton or request-scoped is refused — see [Rule lifetimes and request data](#rule-lifetimes-and-request-data).

### `v.extend(name, RuleClass)` — convenience shortcut

For app-level wiring that doesn't need a full service provider, `v.extend(...)` is a one-liner equivalent:

```typescript
import { v } from 'voltis/validation';
import { PostcodeRule } from '@modules/Shipping/Infrastructure/Validation/Rules/PostcodeRule';

v.extend('postcode', PostcodeRule);
```

`v.extend(...)` resolves the framework-global `RuleRegistry` and calls `register(name, RuleClass)` on it. Call it from a module's `boot()` hook or later. It throws only when the framework's Validation module has not registered yet — at the top level of a file evaluated before the application boots, for example — because the registry singleton isn't published until then.

Both registration paths are equivalent. Use the service-provider pattern when the surrounding module already has a service provider; use `v.extend(...)` for one-off registrations where a service provider would be overkill.

### Rule names are unique

Registering a name that is already registered throws, whichever path registers it:

```
A validation rule is already registered under the name 'postcode'. Duplicate rule names are not allowed — rename the new rule or remove the previous registration.
```

Two registrations under one name almost always mean two providers wiring the same rule, and silently keeping either one would make the wrong rule very hard to trace. The framework registers no names of its own — its built-in rules are methods on the fields — so every registered name is yours.

---

## Using a registered rule

Once a name is registered, any field can reference it via `.rule(name, parameters?)`:

```typescript
v.schema({
    postcode: v.string().required().rule('postcode'),
});

// With parameters:
v.schema({
    postcode: v.string().required().rule('postcode', { country: 'IE' }),
});
```

At validation time, the framework:

1. Looks up `postcode` on the `RuleRegistry` → finds the `PostcodeRule` class.
2. Resolves the class via the DI container — constructor dependencies are satisfied automatically.
3. Calls `configure(parameters)` on the resolved instance with the chain-time params.
4. Calls `validate(value, context)` and awaits the result.

The chain method can be called with or without parameters. Rules that don't take any params can omit the second argument.

### Multiple parameters

Parameters are passed as a record of arbitrary keys:

```typescript
v.string().rule('postcode', { country: 'GB', allowPoBoxes: false });
v.string().rule('inEnum', { values: ['admin', 'user', 'guest'] });
```

The rule's `configure(parameters)` decides how to consume them. Type the parameter map narrowly inside the rule class (e.g. `parameters as PostcodeParameters`) so the rule body stays type-safe.

---

## Inline custom checks: `.custom(fn)`

For one-off checks that don't warrant a full class, use `.custom(fn)`:

```typescript
v.schema({
    score: v.number().required().custom(function(value)
    {
        if (value === 13)
        {
            return 'Score 13 is unlucky.';
        }
        return true;
    }),
});
```

The function receives the parsed value (already type-checked) and returns `true` (pass) or a string message (fail). Async predicates are supported — return a `Promise<true | string>`.

`.custom(fn)` doesn't go through the registry or DI. Use it for:

- Inline checks that won't be reused.
- Cases where a closure capturing local state is more natural than a class.
- Prototyping a rule before extracting it into a registered class.

`.message(text)` doesn't apply to `.custom()` — the function's return string IS the message. To customise a message from outside, use the `<fieldPath>.custom` key in `RequestValidation.messages()`.

---

## Lifecycle: rule resolution and DI

Every `.rule(name, parameters)` call creates a deferred reference (`{ name, parameters }`) on the field. At validation time, the schema asks the framework-global rule resolver to materialise each one:

1. `RuleRegistry.classFor(name)` → returns the registered class.
2. `ServiceContainer.resolve(class)` → constructs an instance with DI applied — against the current request's store when validation runs inside a request, so request-scoped dependencies are the request's own instances.
3. `instance.configure(parameters)` → injects the chain-time params.
4. The instance is appended to the field's effective rule list and runs in order.

Every use of a rule gets a fresh instance, so its parameters and any per-call state stay with that use — which is why a rule class is never registered as a singleton or request-scoped. See [Rule lifetimes and request data](#rule-lifetimes-and-request-data).

A name nothing registered fails at this step with `No validation rule registered under the name 'postcode'.` It is a thrown error that rejects the whole validation run, not a validation failure, and it surfaces only once a present value of the right type reaches the field's rules.

### Async-safe by default

Rule resolution happens once a field's presence, null and type checks have passed, before any of its rules run — so by the time any rules run, every deferred reference has been resolved and configured. Resolved named rules run after every rule chained on the field, wherever `.rule(...)` sits in the chain. The DI roundtrip is `await`ed, so a rule's dependencies — factory-built ones, and request-scoped ones resolved against the current request — are ready before any rule runs.

---

## Rule lifetimes and request data

### A rule class is built for every use

Never register a rule class as a singleton or request-scoped. `configure(parameters)` writes each use's parameters onto the instance, so an instance shared between uses would run one use's check with another's parameters — a request-scoped class shares one instance between every use in a request, and a singleton between every request at once. Leave the class unregistered, so the container builds it from the dependency map, or register it transient.

The registry enforces this. A rule whose class the container holds as a singleton or request-scoped is refused with `RuleLifetimeMismatchError` — at boot, when the rule is registered, and again when it is resolved, so a binding added after registration is caught too:

```text
RuleLifetimeMismatchError: Validation rule 'postcode' (PostcodeRule) is registered with the
container as request-scoped, so one instance would serve every use in a request and each use
would run with the parameters of whichever use was configured last. A rule is built fresh for
every use, because configure() writes each use's parameters onto the instance. Leave
PostcodeRule unregistered or register it transient, and move shared or per-request state into
a service the rule takes in its constructor.
```

### Reaching request data from a rule

State that outlives one use belongs in a **service the rule takes**, never on the rule class:

- **Shared, process-wide state** — a postcode directory, an API client — goes in a singleton service the rule takes in its constructor.
- **Per-request state** — the storefront a request is for, say — goes in a request-scoped service. A rule reaches it in one of three ways:
  - **Constructor injection.** When validation runs inside a request, or a console command, the rule resolves against that request's store, so a request-scoped service its constructor takes is the request's own instance — the same one the controller and middleware see.
  - **A [request-scoped facade](../core-concepts/facades-and-helpers.md#request-scoped-facades) read inside `validate()`.** Validation runs inside the request's scope, so the read returns the current request's instance.
  - **A rule parameter**, when the caller already holds the value: `.rule('ownedBy', { ownerId })`.

```typescript
// Illustrative — CurrentStorefront is a userland service registered request-scoped,
// holding the storefront a middleware picked from the request's host:
//   container.requestScoped(CurrentStorefront, CurrentStorefront);
import type { RuleResult, ValidationContext, ValidationRule } from 'voltis/validation';
import { CurrentStorefront } from '@modules/Shop/Application/Services/CurrentStorefront';

export class AcceptedCurrencyRule implements ValidationRule<string>
{
    public readonly name: string = 'acceptedCurrency';

    // The rule class stays unregistered; the storefront it takes is the
    // current request's instance.
    public constructor(private readonly storefront: CurrentStorefront) {}

    public validate(currencyCode: string, _context: ValidationContext): RuleResult
    {
        return this.storefront.acceptsCurrency(currencyCode) ? true : 'The :attribute is not one this store accepts.';
    }
}
```

Outside a request scope — a console command declaring `runsInRequestScope = false`, or a callback that outlived its request — there is no request to resolve against: a request-scoped dependency is built for that one resolution and shared with nothing.

---

## Where the framework finds the resolver

The validation module publishes the rule resolver to a global accessor during framework boot (in `ValidationFrameworkModule`). `RequestValidation.validateAgainst(...)` reads it from the global so the controller call site (`request.validate(MyRequest)`) doesn't need DI plumbing.

This is the same pattern the Logging module uses for `log()`. The accessor is internal — userland never calls it directly.

If you're running validation outside an HTTP request (e.g. in a console command or a unit test), you can pass an explicit resolver as the second argument to `RequestValidation.validateAgainst(rawData, resolveNamedRule)`. For ad-hoc use without DI, leave the parameter off — the schema will throw a clear error if you reference a named rule with no resolver available.

---

## Putting it all together

A complete example: register a postcode rule, use it in a Form Request.

```typescript
// Illustrative — four files in brief, each under its path, with their imports left out; this.shipments is a service of your own
// modules/Shipping/Infrastructure/Validation/Rules/PostcodeRule.ts
export class PostcodeRule implements ValidationRule<string>
{
    public readonly name: string = 'postcode';
    private parameters: { country?: string } = {};

    public constructor(private readonly postcodes: PostcodeDirectory) {}

    public configure(parameters: Record<string, unknown>): void
    {
        this.parameters = parameters as { country?: string };
    }

    public async validate(value: string): Promise<RuleResult>
    {
        const country = this.parameters.country ?? 'GB';
        return await this.postcodes.isDeliverable(value, country) ? true : 'We cannot deliver to that postcode.';
    }
}

// modules/Shipping/Infrastructure/Providers/ShippingServiceProvider.ts
public override async boot(container: ServiceContainer): Promise<void>
{
    const registry = await container.resolve<RuleRegistry>('RuleRegistry');
    registry.register('postcode', PostcodeRule);
}

// modules/Shipping/Interface/Requests/CreateShipmentRequest.ts
export class CreateShipmentRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            postcode: v.string().required().rule('postcode', { country: 'GB' }),
            reference: v.string().required().min(2),
        });
    }
}

// modules/Shipping/Interface/Controllers/ShipmentController.ts
public async store(context: Context): Promise<HttpResponse>
{
    const data = await context.request.validate(CreateShipmentRequest);
    await this.shipments.create(data);
    return context.response.json({ created: true });
}
```

The `postcode` rule's `validate()` is async, so the controller's `request.validate(...)` awaits the directory lookup naturally. The 422 response for an undeliverable postcode lands without any extra rendering code.

---

## Stub rule names

**Not yet implemented — planned for a future release.** File-upload and phone-number validation are coming, and these names belong to their rules:

- **File:** `image`, `mimes`, `mimeTypes`, `dimensions`, `fileSize`, `extensions`.
- **Phone:** `phone`.

None of them exists yet, and none is registered or reserved, so nothing stops a custom rule from taking one. Choose another name, so your rule cannot collide with the built-in rule when it ships. With nothing registered under the name, `.rule('image')` throws `No validation rule registered under the name 'image'.` See [Rules reference — stub rules](./rules.md#stub-rules-coming-soon) for what each one checks.

---

## Related

- [Rules reference](./rules.md) — every built-in rule, before you write one of your own.
- [Database rules](./database-rules.md) — `.unique()` and `.exists()`, the built-in checks against a table column.
- [Form Requests](./form-requests.md) — the `RequestValidation` class a registered rule is used from.
- [Messages and errors](./messages-and-errors.md) — overriding a custom rule's message with `messages()`, and `:placeholder` substitution.
- [Dependency injection](../architecture/dependency-injection.md) — how the container resolves a rule class and its constructor dependencies.
- [Service Container — Singletons and Request-Scoped Services](../core-concepts/service-container.md#singletons-and-request-scoped-services) — the lifetime rules a rule's dependencies follow.
