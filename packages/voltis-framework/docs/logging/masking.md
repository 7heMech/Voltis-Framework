# Hiding secrets

Every log record has its secrets hidden before it reaches a transport. A field with a secret name, such as `password` or `token`, is written as `[hidden]` wherever it sits in the record, and so are the secrets written inside text: the password in an address, a token in a query string, an `Authorization` header's line. It is on in every new app, and needs nothing from your code.

It exists because secrets reach logs by accident. A context object logged whole carries the field nobody meant to log, and an HTTP client's error, logged when it goes unhandled, carries the request it sent, credentials included. A log file is read by more people, and kept for longer, than the database the secret came from.

```typescript
// Illustrative — in a handler of the Billing module
log().channel('Billing').error('Charge failed: token=tok_8f2a was refused', {
    orderId: 42,
    customer: { email: 'ada@example.com', newPassword: 'hunter2' },
    apiKey: 'sk_live_51H8',
    callback: 'https://shop.example/hooks/pay?token=tok_8f2a&order=42',
    error: gatewayError,   // carries the request's Authorization header
});
```

The JSON line, as a new app writes it:

```json
{"ts":"2026-12-08T09:30:00.000Z","level":"error","channel":"Billing","message":"Charge failed: token=[hidden] was refused","context":{"orderId":42,"customer":{"email":"ada@example.com","newPassword":"[hidden]"},"apiKey":"[hidden]","callback":"https://shop.example/hooks/pay?token=[hidden]&order=42","error":{"name":"PaymentGatewayError","message":"401 from https://shop:[hidden]@pay.example.com/v1/charges","properties":{"status":401,"headers":{"Authorization":"[hidden]","Accept":"application/json"}},"stack":["charge (modules/Billing/Infrastructure/Services/StripeGateway.ts:77)"]}},"extra":{"env":"production"}}
```

The same record in the console:

```
2026-12-08T09:30:00.000Z [Voltis] [Billing]      ERROR  Charge failed: token=[hidden] was refused
  context={ orderId=42, customer={"email":"ada@example.com","newPassword":"[hidden]"}, apiKey="[hidden]", callback="https://shop.example/hooks/pay?token=[hidden]&order=42" } extra={ env="production" }
PaymentGatewayError: 401 from https://shop:[hidden]@pay.example.com/v1/charges
    properties={ status=401, headers={"Authorization":"[hidden]","Accept":"application/json"} }
    at charge (modules/Billing/Infrastructure/Services/StripeGateway.ts:77)
```

What is not a secret is written as it was logged, so the line still says what happened.

---

## The configuration

Masking is set in the `masking` block of `config/logging.ts`. A new app ships it written out:

```typescript
// config/logging.ts — the masking block
masking: {
    enabled: true,

    fields: {
        named: [
            'token',
            'secret',
            'authorization',
            'proxy-authorization',
            'cookie',
            'set-cookie',
            'api_key',
            'x-api-key',
            'access_token',
            'refresh_token',
            'client_secret',
        ],

        containing: ['password'],
    },

    hideSecretsInText: true,
},
```

| Setting | What it does | Left out |
|---|---|---|
| `enabled` | Whether a record's secrets are hidden at all. | `true` |
| `fields.named` | A field is hidden when its name is one of these. | The list above |
| `fields.containing` | A field is hidden when its name contains one of these words. | `['password']` |
| `hideSecretsInText` | Whether the secrets written inside text are replaced too, as [Secrets inside text](#secrets-inside-text) lists. | `true` |

Both lists are your app's own: add names, remove them, or empty a list. A list left out of the file is the framework's list above, so an app that removes the whole block still has every secret hidden.

The settings are checked when the app starts. A switch that is not `true` or `false`, a list that is not a list, or an entry that names no field (an empty one, or one made only of `_` and `-`) stops the boot with a `LoggerError` naming the setting.

---

## Field names

A field whose name is secret has its whole value replaced, whatever the value is: text, a number, an object or a list. A field whose value is `null` keeps `null`, since there is nothing to hide.

Names are compared without regard to case, and with every `_` and `-` left out. So one entry, `api_key`, also names `apiKey`, `API_KEY` and `api-key`, and you list a name once, however your code and the libraries you use spell it.

The two lists differ in how much of a name has to match:

- **`named` matches the whole name.** `token` hides a field called `token` or `TOKEN`, but not `resetToken` or `tokenCount`. This is the lenient rule, and the one most names belong in: it hides the fields that hold a secret, and leaves fields that only mention one alone.
- **`containing` matches part of a name.** `password` hides `password`, `newPassword`, `password_confirmation` and `currentPassword`, which a change-password form sends. It also hides `passwordChangedAt`, which holds no secret. This is the strict rule: use it for a word that should never appear in a logged field's name.

| Field name | `named: ['token']` | `containing: ['token']` |
|---|---|---|
| `token` | hidden | hidden |
| `Token`, `TOKEN` | hidden | hidden |
| `resetToken` | written | hidden |
| `tokenCount` | written | hidden |
| `tokens` | written | hidden |

Add the names of your own app's secrets to `named`:

```typescript
// config/logging.ts — part of the masking block
fields: {
    named: [
        // ...the shipped names
        'card_number',
        'webhook_signing_key',
    ],

    containing: ['password', 'otp'],
},
```

### Where a field is found

A field is judged by its name wherever it sits in a record:

- **In the context and the extra,** at any depth, inside objects and lists. A field a [processor](./processors.md) adds to `extra` is judged like any other.
- **In an error's log details** (its own fields, such as an HTTP client error's `config.headers`), in its `cause` chain, and in the errors an `AggregateError` gathers. The keys an error is written under, `name`, `message`, `stack`, `cause` and `errors`, are never judged as field names.
- **In a `Map`,** whose entry is hidden when its key is a secret name: `new Map([['set-cookie', '…']])`.
- **In a list of names, each followed by its value,** which is how Node keeps a request's headers under `rawHeaders` and `rawTrailers`: `['Host', 'pay.example', 'Authorization', '[hidden]']`. A list under any other name is not read this way, so `missingFields: ['password', 'email']` is written as it is.

---

## Secrets inside text

A secret can sit in a string where no field name says so: an address an error's message quotes, a request kept as one string, a response body kept as JSON text. With `hideSecretsInText` on, every string in a record is read for these, the message, every error's message and its stack frames included:

| What | Before | After |
|---|---|---|
| The password in an address, a connection string included | `postgres://app:p4ss@db/shop` | `postgres://app:[hidden]@db/shop` |
| A `name=value` pair whose name is a secret field name, after `?`, `&`, `;`, a space or at the start | `/hook?token=abc&page=2` | `/hook?token=[hidden]&page=2` |
| A `"name": value` pair in JSON text whose name is a secret field name | `{"access_token":"at_1"}` | `{"access_token":"[hidden]"}` |
| The rest of the line after `Authorization:`, `Proxy-Authorization:`, `Cookie:` or `Set-Cookie:` | `Cookie: sid=abc; theme=dark` | `Cookie: [hidden]` |
| The credential after `Bearer` or `Basic` | `sent Bearer eyJhbGciOi.e30.sig` | `sent Bearer [hidden]` |

The pairs are judged by the same two lists as fields. A pair's name written with percent escapes (`%74oken`) is judged as the name it stands for, and a name in brackets (`user[password]`) by its last part as well.

Ordinary sentences are kept readable:

- **A word after `Bearer` or `Basic`** is kept when it is an ordinary word: letters only, none in upper case after the first, and no more than 20 of them. So `Basic authentication failed` is written as it is.
- **A JSON pair whose value is an object or a list** is left as it is, and each pair inside it is judged by its own name.
- **A secret name in a sentence,** such as `the token was refused` or `token: missing`, is text: only a `name=value` pair and a quoted JSON name are read as pairs.

A header's name is matched wherever it appears, so a sentence holding one and a colon loses the rest of its line: `Bad cookie: missing` is written as `Bad cookie: [hidden]`. The patterns cannot tell a header's line from such a sentence, and they hide both rather than keep a real cookie.

Every pattern reads a string once, from start to end, so masking costs time in proportion to a string's length, and a hostile string cannot make it slow.

Turning `hideSecretsInText` off leaves every string as it was logged, while fields are still hidden by their names.

---

## What masking never changes

Masking works on the record the logger writes for its transports, not on your values. An object you log keeps every value it had: the password you logged is still in your object after the call, and only the log holds `[hidden]`.

A [processor](./processors.md) runs before masking, and sees the record as it was logged. What it adds to `extra` is masked with the rest.

---

## Errors and `ErrorLogDetails`

Masking and [`ErrorLogDetails`](./formatters.md#keeping-a-field-out-of-the-log) both keep things out of the log, and they do different jobs:

- **Masking is a safety net for code you did not write.** It hides fields by their names and secrets by their shapes, so a library's error with an `Authorization` header, or a token in an address, is safe however it reaches the log.
- **`ErrorLogDetails` is for the errors you know.** It keeps out a field whose name says nothing about what it holds, which no masking rule can find: an error's `detail` that repeats a row's values, the addresses a mail server refused, a stored hash. `limitTo()` also keeps a library's error short, by writing only the fields that help, which masking does not do.

Use both: masking stays on, and an error class of your own whose field holds personal data or a secret under an ordinary name uses `ErrorLogDetails.leaveOut()`.

---

## Custom transports and formatters

The logger writes each record once, before the first transport receives it, and hands every transport the same written record, a `WrittenLogRecord`. So a transport or a formatter you write receives masked values without calling anything, and cannot write a value the rules hide.

In a written record, `context` and `extra` hold each value in the plain form [How each value is written](./formatters.md#how-each-value-is-written) lists: a `Date` as its ISO text, a class instance as its fields, an `Error` as its name, message, log details and stack frames. `message` has had its secrets replaced.

A transport that needs to look at a live value, such as the class of the `Error` that was thrown, reads it from `record.asLogged()`, which hands back the record as the log call made it:

```typescript
// Illustrative — in a transport of your own; pager is your alerting service's client
public async handle(record: WrittenLogRecord): Promise<void>
{
    // Decide from the live error; send only the written record's values.
    if (record.asLogged().context['error'] instanceof PaymentGatewayError)
    {
        await pager.alert({ channel: record.channel, message: record.message, context: record.context });
    }
}
```

**Nothing in `asLogged()` is masked.** Decide with what you read from it, and send or write only the written record's values, as above. A service that wants the `Error` object itself, such as an error tracker, receives it unmasked, its message and fields included: send the error's written form from `record.context` instead, or limit the error with `ErrorLogDetails` where it is thrown. `asLogged()` is a function, so a written record passed to `JSON.stringify` never includes it.

[Writing a custom transport](./transports.md#writing-a-custom-transport) and [Writing a custom formatter](./formatters.md#writing-a-custom-formatter) show both whole.

---

## Turning it off

`enabled: false` writes every record as it was logged. Turn it off only where logs never leave a developer's own machine, and keep it on in every environment that runs on a server.

To hide fewer fields, change the lists instead: remove a name from `named`, or move a word out of `containing`.

---

## When masking fails

If masking a record throws, which a bug in the masking code would cause, the record is still written, with a fixed message in place of its own and with no context and no extra, since a value that was not masked must not be written:

```
[This record's message, context and extra were not written: masking its secrets failed]
```

The failure itself is printed to the process's error output, naming the record's channel and level and none of its values. The record keeps its level and channel, so it still shows that something was logged.

---

## What to watch

- **A secret with no name and no shape is written.** A field called `value` holding an API key, or a key in the middle of a sentence with nothing before it, matches no rule. Name your fields for what they hold, and add your own names to `named`.
- **An unquoted value ends at the first space.** `password=two words` hides `two` and writes `words`; a quoted value, `password="two words"`, is hidden whole.
- **A short lower-case word after `Bearer` or `Basic` is kept,** since it reads as an ordinary word: a credential of 20 lower-case letters or fewer, and nothing else.
- **A job's payload is masked only where it is logged.** The copy of a payload the queue stores in its tables is kept as it was queued. Hiding named payload fields there is *Not yet implemented*, so keep secrets out of a job's payload: pass an id, and let the job read what it needs ([Jobs](../queue/jobs.md)).
- **`console.log()` is not the logger.** A value printed with it is written as it is.
- **Your own patterns are not supported yet.** The patterns for secrets inside text are the framework's own. A setting for an app's own patterns is *Not yet implemented*.

---

## Related

- [Logging](./index.md) — the `masking` block among the rest of `config/logging.ts`, and how a record flows from a log call to the transports.
- [Formatters](./formatters.md) — how each value is written, and `ErrorLogDetails` for an error's own fields.
- [Transports](./transports.md) — writing a transport of your own, and the log injection defence, which escapes what masking leaves.
- [Processors](./processors.md) — what runs before masking, and sees the record as it was logged.
- [Staying secure](../security/staying-secure.md) — the other things that keep an app's secrets out of reach.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the deployment checklist, masking among it.
