# Session schemas

Every value in a session is read and written through a typed key, and every key comes from a schema a module declares. There is no way to read or write the session by a string.

```typescript
// modules/Cart/Interface/Session/CartSession.ts
import { SessionSchema } from 'voltis/session';

type CartLine = { readonly sku: string; readonly quantity: number };

export const CartSession = SessionSchema.define('cart', {
    items: SessionSchema.value<readonly CartLine[]>(),
    coupon: SessionSchema.value<string>(),
});
```

```typescript
// Illustrative — in a controller action on a route with a session
context.session.put(CartSession.coupon, 'SPRING');

const items = context.session.get(CartSession.items);   // readonly CartLine[] | undefined
```

---

## Why typed keys

- **A value comes back with its type.** `get(CartSession.items)` is typed `readonly CartLine[] | undefined`, so a read needs no cast, and `put()` refuses a value of the wrong type at compile time.
- **A misspelt key is a compile error,** never a value that silently reads as missing.
- **The stored key is written out once,** in the schema, so it survives renaming a class or moving a file. A stored key outlives a deploy: sessions written before it are still read after it.

---

## Declaring a schema

`SessionSchema.define(namespace, entries)` takes a namespace and an object of entries, and hands back a frozen object of keys, one per entry.

- **`SessionSchema.value<Type>()`** declares a value of `Type`. The type must be one a session can hold: see [What a value may hold](./using-the-session.md#what-a-value-may-hold). It is checked when a value is stored, at runtime, since TypeScript cannot check it at the declaration.
- **Each value is stored under `<namespace>.<entry name>`**: `cart.items` and `cart.coupon` above.
- **`storedAs`** stores an entry under a name of your choosing, in place of the entry's own: `SessionSchema.value<number>({ storedAs: 'page_views' })` is stored as `cart.page_views` whatever the entry is called. Use it to rename an entry in code without losing the values older sessions hold.

The names are checked as the schema is declared, which is as its file loads, so a mistake fails the boot with a `SessionSchemaError`:

- **The namespace** is lowercase letters, digits and underscores, starting with a letter: `cart`, `session_demo`.
- **A stored name** (the entry's name, or its `storedAs`) is letters, digits and underscores, starting with a letter. It can hold no dot, which joins it to its namespace, and cannot start with `$`, which marks the framework's own keys, so no schema can reach the session's bookkeeping.
- **Two entries of one schema** cannot be stored under the same key.

Each key carries its stored key as `storedKey`, such as `cart.items`, for a log line or a test.

---

## Where schemas live

- **A module's own values** go in its `Interface/Session/` folder, one schema per file: `modules/Cart/Interface/Session/CartSession.ts`.
- **Values several modules read,** such as a notice any module can flash for the next page, go in `shared/Interface/Session/`: `shared/Interface/Session/NoticeSession.ts`.

```typescript
// shared/Interface/Session/NoticeSession.ts
import { SessionSchema } from 'voltis/session';

export const NoticeSession = SessionSchema.define('notice', {
    status: SessionSchema.value<string>(),
});
```

**Give each schema a namespace of its own.** Two schemas declared with one namespace share its keys, and nothing detects it: the framework would need process-wide state to check, for a mistake that a namespace named after its module avoids.

---

## A worked example: a checkout

A checkout that runs over several pages is a typical use of the session: each step stores what it collected, and the last step reads it all back. A `Checkout` module declares its values in one schema:

```typescript
// modules/Checkout/Interface/Session/CheckoutSession.ts
import type { LocalDate } from 'voltis/datetime';
import { SessionSchema } from 'voltis/session';

export type CheckoutStep = 'delivery' | 'payment' | 'review';

export type BasketLine = {
    readonly sku: string;
    readonly quantity: number;
};

export type DeliveryAddress = {
    readonly recipient: string;
    readonly line1: string;
    readonly line2: string | null;
    readonly town: string;
    readonly postcode: string;
};

export const CheckoutSession = SessionSchema.define('checkout', {
    // What the visitor chose. Prices are read from the catalogue when the
    // order is placed, never kept here, so a change between steps is not missed.
    lines: SessionSchema.value<readonly BasketLine[]>(),
    coupon: SessionSchema.value<string>(),

    // How far the visitor got, so a return to the checkout lands on that step.
    step: SessionSchema.value<CheckoutStep>(),

    // What the delivery step collected.
    deliveryAddress: SessionSchema.value<DeliveryAddress>(),
    deliveryDate: SessionSchema.value<LocalDate>(),

    // Renamed in code from giftNote: storedAs keeps reading what older sessions hold.
    giftMessage: SessionSchema.value<string | null>({ storedAs: 'giftNote' }),
});
```

What the schema shows:

- **The value types sit beside the schema, exported,** so a controller, a resource or a test can name them.
- **A union of string literals,** such as `CheckoutStep`, is plain data: the session stores the string, and the key keeps the union type.
- **A `LocalDate` is stored as text and comes back as a `LocalDate`,** as every temporal value from `voltis/datetime` does.
- **`string | null` keeps two cases apart:** `null` is a gift message the visitor left empty, and `undefined`, which `get()` returns for a value never stored, is a delivery step that has not run yet.
- **`storedAs` keeps a renamed entry readable** by sessions written before the rename.

The controller stores each step's values as the visitor completes it, and reads them back on the review page:

```typescript
// modules/Checkout/Interface/Controllers/CheckoutController.ts
import { Controller, bindController } from 'voltis/http';
import type { Context, HttpResponse } from 'voltis/http';
import type { RequestSession } from 'voltis/session';
import { v } from 'voltis/validation';

import { CheckoutSession } from '@modules/Checkout/Interface/Session/CheckoutSession';
import { NoticeSession } from '@shared/Interface/Session/NoticeSession';

const deliveryForm = v.schema({
    recipient: v.string().required().max(100),
    line1: v.string().required().max(200),
    line2: v.string().nullable().max(200),
    town: v.string().required().max(100),
    postcode: v.string().required().max(10),
    deliveryDate: v.localDate().required(),
    giftMessage: v.string().nullable().max(500),
});

export class CheckoutControllerDefinition extends Controller
{
    public async saveDelivery(context: Context): Promise<HttpResponse>
    {
        const session = context.session;

        if ((session.get(CheckoutSession.lines) ?? []).length === 0)
        {
            return context.redirect.route('basket.show');
        }

        const delivery = await v.validate(await context.request.body.all(), deliveryForm);

        session.put(CheckoutSession.deliveryAddress, {
            recipient: delivery.recipient,
            line1: delivery.line1,
            line2: delivery.line2,
            town: delivery.town,
            postcode: delivery.postcode,
        });
        session.put(CheckoutSession.deliveryDate, delivery.deliveryDate);
        session.put(CheckoutSession.giftMessage, delivery.giftMessage);
        session.put(CheckoutSession.step, 'payment');

        return context.redirect.route('checkout.payment');
    }

    public async review(context: Context): Promise<HttpResponse>
    {
        const session = context.session;
        const address = session.get(CheckoutSession.deliveryAddress);
        const deliveryDate = session.get(CheckoutSession.deliveryDate);

        if (address === undefined || deliveryDate === undefined)
        {
            return context.redirect.route('checkout.delivery');
        }

        return context.response.json({
            lines: session.get(CheckoutSession.lines) ?? [],
            coupon: session.get(CheckoutSession.coupon) ?? null,
            address: address,
            deliveryDate: deliveryDate.toIso(),
            giftMessage: session.get(CheckoutSession.giftMessage) ?? null,
        });
    }

    public async placeOrder(context: Context): Promise<HttpResponse>
    {
        // … place the order from what the session holds …

        this.forgetCheckout(context.session);

        return context.redirect
            .with(NoticeSession.status, 'Thank you, your order was placed.')
            .route('orders.index');
    }

    private forgetCheckout(session: RequestSession): void
    {
        session.forget(CheckoutSession.lines);
        session.forget(CheckoutSession.coupon);
        session.forget(CheckoutSession.step);
        session.forget(CheckoutSession.deliveryAddress);
        session.forget(CheckoutSession.deliveryDate);
        session.forget(CheckoutSession.giftMessage);
    }
}

export const CheckoutController = bindController(CheckoutControllerDefinition);
```

Points worth copying:

- **Check before you read on.** A visitor can open any step's page directly, so each step checks that the values it depends on are there, and sends the visitor back a step when they are not.
- **Store a validated value, not the raw input.** `deliveryDate` is put as the `LocalDate` the validator returned, so every later read has the type the schema declares.
- **Clear the values when the flow ends.** They last as long as the session does. Nothing removes one schema's values as a group, since `flush()` removes every module's, so one method that forgets each key keeps the list in one place.

---

## Changing a value's shape across a deploy

Sessions outlive deploys. When a value's shape changes, the sessions written before the deploy still hold the old shape under the old stored key. Reading it as the new type would hand your code a value of the wrong shape.

Declare the new shape under a new stored name, and the old one as a **former** key with `SessionSchema.former<OldType>(storedName)`:

```typescript
// modules/Cart/Interface/Session/CartSession.ts
import { SessionSchema } from 'voltis/session';

type CartLine = { readonly sku: string; readonly quantity: number };

export const CartSession = SessionSchema.define('cart', {
    // The new shape, stored under a new name.
    items: SessionSchema.value<readonly CartLine[]>({ storedAs: 'items_v2' }),

    // The shape older sessions hold: a list of SKUs, under the old name.
    formerItems: SessionSchema.former<readonly string[]>('items'),
});
```

A former key can be read and removed (`get()`, `has()`, `forget()`, `pull()`) and never written: `put()` and `flash()` refuse it at compile time. Move an older session's value across where you read it:

```typescript
// Illustrative — in a controller action on a route with a session
const session = context.session;
let items = session.get(CartSession.items);

if (items === undefined)
{
    const formerSkus = session.pull(CartSession.formerItems);   // read and remove the old value

    if (formerSkus !== undefined)
    {
        items = formerSkus.map((sku) => ({ sku: sku, quantity: 1 }));
        session.put(CartSession.items, items);
    }
}
```

Once every session written before the deploy has expired (`session.absoluteTimeout` after the deploy at most), the former entry and the code that reads it can go.

---

## Related

- [Using the session](./using-the-session.md) — every method the keys are used with, and what a value may hold.
- [Flash data and redirects](./flash-data-and-redirects.md) — flashing a value through a key, for the next request only.
- [Errors](./errors.md#sessionschemaerror) — `SessionSchemaError` and the other errors a session raises.
- [Module structure](../architecture/module-structure.md) — where `Interface/Session/` sits in a module's layers.
- [Project structure](../getting-started/project-structure.md) — the `shared/` tree, `shared/Interface/Session/` among it.
