# Mail views

A mail view is the HTML body of an email: a class that extends `MailView` from `voltis/mail` and returns an `html` template from `render()`, as a page's view does. It is a base of its own because an email is read in an inbox and not on a page: it has no request, no session and no scripts, and its links are full URLs.

```typescript
// modules/Shop/Application/Mail/Views/OrderShippedMailView.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type OrderShippedMailViewProps = {
    readonly orderId: string;
    readonly customerName: string;
};

export class OrderShippedMailView extends MailView<OrderShippedMailViewProps>
{
    public render(): Template
    {
        return html`
            <h1>Your order is on its way, ${ this.props.customerName }</h1>
            <p><a href="${ this.route('orders.show', { id: this.props.orderId }) }">Track your order</a></p>
            <p><a href="mailto:help@example.com">Email us</a> if anything is wrong.</p>
        `;
    }
}
```

The mail class returns it from `html()`, with its props:

```typescript
// modules/Shop/Application/Mail/OrderShippedMail.ts, in the class
public override html(): OrderShippedMailView
{
    return new OrderShippedMailView({ orderId: this.props.orderId, customerName: this.props.customerName });
}
```

A mail view is built with a plain `new`, never through the container, so it takes no dependencies: whatever it shows arrives in its props, from the mail class that returns it ([Mail classes](./mail-classes.md#dependencies)).

---

## Layouts and components

A mail view can return another mail view in place of a template, which is how a layout is used, and place mail views inside its template, which is how a component is used. The example app has one of each in `shared/Application/Mail/Views/`.

The layout is the frame every email of the app is shown in: the document, its styles, the logo, the mail's own content and a footer.

```typescript
// shared/Application/Mail/Views/Layouts/MailLayout.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type MailLayoutProps = {
    readonly title: string;
    readonly content: Template;
};

export class MailLayout extends MailView<MailLayoutProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>${ this.props.title }</title>
                    <style>
                        body {
                            margin: 0;
                            padding: 24px;
                            font-family: Arial, sans-serif;
                            line-height: 1.5;
                            color: #0f172a;
                            background: #f8fafc;
                        }

                        a {
                            color: #3b82f6;
                        }
                    </style>
                </head>
                <body>
                    <div style="max-width: 560px; margin: 0 auto; padding: 24px; border-radius: 8px; background: #ffffff;">
                        <img src="${ this.embed('public/img/logo.png') }" alt="Example app" width="48" height="48">
                        ${ this.props.content }
                        <p style="margin: 32px 0 0; font-size: 12px; color: #64748b;">
                            Sent by <a href="${ this.url('/') }">the example app</a>.
                        </p>
                    </div>
                </body>
            </html>
        `;
    }
}
```

The component is a link drawn as a button, for a mail's one main action:

```typescript
// shared/Application/Mail/Views/Components/MailButton.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type MailButtonProps = {
    readonly label: string;

    /** Where the button leads: a full URL, as a mail's link helpers build. */
    readonly url: string;

    /** The button's background colour, such as '#3b82f6'. */
    readonly colour: string;
};

export class MailButton extends MailView<MailButtonProps>
{
    public render(): Template
    {
        return html`
            <p>
                <a
                    href="${ this.props.url }"
                    style="display: inline-block; padding: 12px 20px; border-radius: 6px; color: #ffffff; text-decoration: none; ${ this.styles({ backgroundColor: this.props.colour }) }"
                >${ this.props.label }</a>
            </p>
        `;
    }
}
```

A mail's own view returns the layout built around its content, and places the button inside that content:

```typescript
// modules/Shop/Application/Mail/Views/InvoiceReadyMailView.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailButton } from '@shared/Application/Mail/Views/Components/MailButton';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

type InvoiceReadyMailViewProps = {
    readonly name: string;
    readonly downloadUrl: string;
};

export class InvoiceReadyMailView extends MailView<InvoiceReadyMailViewProps>
{
    public render(): MailLayout
    {
        return new MailLayout({
            title: 'Your invoice',
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">Your invoice is ready</h1>
                <p>Hello ${ this.props.name }, your invoice is ready to download. The link works for seven days.</p>
                ${ new MailButton({ label: 'Download the invoice', url: this.props.downloadUrl, colour: '#3b82f6' }) }
                <p>Every invoice is also in <a href="${ this.route('invoices.index') }">your order history</a>.</p>
            `,
        });
    }
}
```

A view that returns its layout declares the layout's own type as its return type, as `render(): MailLayout` does, exactly as a page's view does ([Views and templates — returning a layout](../views/views-and-templates.md#returning-a-layout)). [Designing an email](./designing-an-email.md) takes this layout a piece at a time, with why each piece is written as it is.

---

## Values are escaped

A mail view's template is written with the same `html` tag as a page's view, and every value is escaped by the place it sits in: text between tags, a quoted attribute, a URL attribute. A visitor's name in a subject line or a heading can never become markup. [Escaping](../views/escaping.md) covers what each place takes, `raw()` for HTML the app already trusts, and the places where a value is refused.

A mail differs from a page in these places, each covered below: a link must be a full URL, a value in a `style` attribute goes through `styles()`, and a file can be carried inside the email with `embed()`.

---

## What a mail view has

| Helper | What it does |
| --- | --- |
| `this.route(name, parameters?)` | A link to a named route, as a full URL on `app.url`. |
| `this.url(path, query?)` | A link to a path within the app, as a full URL on `app.url`. |
| `this.signedRoute(name, parameters?)` | A signed link to a named route, for an unsubscribe link. |
| `this.temporarySignedRoute(name, expiresAt, parameters?)` | A signed link that also stops working at a time, such as a link to download an invoice for a week. |
| `this.styles({ … })` | CSS declarations to write into a `style` attribute, each checked. |
| `this.embed(path, options?)` | A file carried inside the email, such as a logo. |
| `this.sanitise(html, policy?)` | HTML a visitor wrote, cleaned ([Sanitising HTML](../views/sanitising-html.md)). |
| `this.attributes({ … })` | Attributes that are there only some of the time ([Escaping — attributes that come and go](../views/escaping.md#attributes-that-come-and-go)). |

What it does not have: `old()`, `errors()`, `csrfInputField()`, `csrfMetaTag()`, `assets()`, `jsonDataBlock()`, `stack()` and `pushTo()`. Each reads a request, a session, the front-end build or a page's scripts, none of which an email has, so they are not on the class and cannot be called by mistake.

The link helpers and `embed()` work only while the framework renders the view for a mail it is building. In an app with no HTTP module, which is what knows the app's routes and address, the link helpers throw `MailHelperUnavailableError`.

---

## Links

### A link written properly

Every address in an email is a full URL, since an inbox has no page for a path to be read against. Build one with `this.route()`, `this.url()` or a signed route helper, each of which returns a full URL on `app.url`:

```typescript
html`<p><a href="${ this.route('orders.show', { id: this.props.orderId }) }">Track your order</a></p>`
```

A `mailto:` or `tel:` link is a full address too, and is written as it is. An address is never taken from a request, since a mail is often built with no request at all, and `app.url` must therefore be the address readers reach the app at: [Configuration](./configuration.md) covers it.

### A link that is only sometimes there

When a link's address may be missing, write the attribute with `this.attributes()`, which writes it when there is an address and leaves it out for `null` or `undefined`:

```typescript
// modules/Calendar/Application/Mail/Views/Components/EventTitle.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type EventTitleProps = {
    readonly title: string;
    readonly url: string | null;
};

export class EventTitle extends MailView<EventTitleProps>
{
    public render(): Template
    {
        return html`
            <a ${ this.attributes({ href: this.props.url }) }>${ this.props.title }</a>
        `;
    }
}
```

With `null`, the `<a>` tag is still written, with no `href`, so a mail client shows its text as ordinary text that cannot be clicked.

### Leaving the link out

Usually, when there is no address, the link itself should go. Choose the whole element in the template:

```typescript
// modules/Calendar/Application/Mail/Views/Components/EventLink.ts, in the class
public render(): Template
{
    return this.props.url === null
        ? html`<span>${ this.props.title }</span>`
        : html`<a href="${ this.props.url }">${ this.props.title }</a>`;
}
```

### What is refused

In a mail view, these addresses are refused when a value writes them, in the template or through `attributes()`, with `UnrenderableValueError`, though a page's view allows them. An address written in the template's own text, such as `href="/account"`, has no value in it and is sent as it is written, so write it in full, or build it with a link helper:

- **An empty address,** such as `href="${ null }"` written inline, or an empty or white-space string. In an email that is a link that goes nowhere, and it is most often a value that is missing.

  ```
  Can't write an empty address into 'href' in an email in OrderShippedMailView.render near "<a href=\"". The value is missing or empty, and an empty address in an email is a link that goes nowhere. To leave the attribute out when there is no address, write it with attributes(), as in <a ${ this.attributes({ href: url }) }>, which writes nothing for null or undefined.
  ```

  Given to `attributes()`, an empty string is refused too, and `null` or `undefined` leaves the attribute out.

- **A relative address,** such as a path:

  ```
  Can't write a relative address into 'href' in an email in OrderShippedMailView.render near "<a href=\"". An inbox has no page to read a path against, so every address in an email is a full URL. Build it with route(), url() or a signed route helper, which return one.
  ```

A URL whose scheme a page may not link to, such as `javascript:`, is written as `about:invalid` and logged, in a mail view as in a page's view ([Escaping — URLs](../views/escaping.md#urls)).

---

## Styles

Fixed CSS is written as it is: in a `<style>` block in the layout's `<head>`, and in `style` attributes. A style whose value is not fixed, such as a colour that comes from the props, goes into a `style` attribute through `this.styles()`:

```typescript
// modules/Shop/Application/Mail/Views/Components/StatusBadge.ts, in the class
public render(): Template
{
    return html`
        <span
            style="display: inline-block; padding: 2px 8px; border-radius: 4px; color: #ffffff; ${ this.styles({
                backgroundColor: this.props.colour,
                fontWeight: this.props.isUrgent ? 'bold' : null,
            }) }"
        >${ this.props.label }</span>
    `;
}
```

Escaping does not make a value safe in a `style` attribute, because the mail client reads the attribute as CSS: a value could end its declaration and start others, or name an address to load. So `styles()` checks each declaration before it is written, and is the only value the renderer writes into a `style` attribute.

- **Property names are written in camelCase,** with letters only: `backgroundColor` is written as `background-color`. A custom property (`--name`) or a vendor prefix is not taken.
- **A value is text or a number.** `null`, `undefined` and `false` leave the declaration out, so a style can be there only some of the time, as `fontWeight` is above. An empty string is refused: pass `null` to leave a declaration out.
- **A value may not hold** `;`, `{`, `}`, `<`, `>`, a backslash, a comment, a quote with no partner, a line break or a control character, since each could end the declaration or start another.
- **A value may call only the CSS functions on a fixed list,** by group:
  - colours, such as `rgb()`, `hsl()`, `oklch()` and `color-mix()`;
  - maths, such as `calc()`, `min()`, `max()` and `clamp()`;
  - custom properties and the environment's own values, `var()` and `env()`;
  - gradients, such as `linear-gradient()` and `radial-gradient()`;
  - transforms, such as `translate()`, `scale()` and `rotate()`;
  - filters, such as `blur()` and `drop-shadow()`;
  - shapes for `clip-path` and `shape-outside`, such as `circle()` and `polygon()`;
  - grid tracks, such as `repeat()` and `minmax()`;
  - timing functions, such as `cubic-bezier()` and `steps()`;
  - counters, `counter()` and `counters()`.

A function off the list is refused by name, so one a future version of CSS adds is refused until the list names it. A function that loads an address, reads from the document or runs script, such as `url()`, `image-set()` or `attr()`, is never allowed. A style that needs one is written in the template's own text, where the app wrote it:

```
The style 'backgroundImage' given to styles() cannot be written: its value calls url(), which is not one of the CSS functions a style written from a value may call. A function that loads an address, reads from the document or runs script, such as url(), image-set() or attr(), is never allowed. Write a style that needs one in the template's own text.
```

A refused declaration throws `InvalidStyleDeclarationError` from `voltis/view`, which names the property and never repeats the value. Any other value written into a `style` attribute throws `TemplatePositionError`, apart from `null`, `undefined` and `false`, which write nothing there as anywhere else. A value inside a `<style>` block is refused in every view, so a `<style>` block holds fixed CSS only.

---

## Images

An image is either linked or carried inside the email:

- **Linked,** with `this.url()`, from a file in the app's `public/` folder: `<img src="${ this.url('/img/product.png') }" alt="…">`. The mail client loads it from the app's address when the email is opened, and many hold it back until the reader allows images.
- **Carried inside the email,** with `this.embed()`: `<img src="${ this.embed('public/img/logo.png') }" alt="…">`. The file is read when the mail is sent and travels with it, so it shows without anything being loaded from the web.

What `embed()` returns is written only as the whole value of an attribute that holds an address, such as `src`, and a file embedded more than once in one email is carried once. [Attachments and images](./attachments-and-images.md) covers where `embed()` reads a file from, and [Designing an email](./designing-an-email.md#embedded-or-linked-images) covers which to choose.

---

## The types a mail view uses

| Type | From | What it is |
| --- | --- | --- |
| `StyleMap` | `voltis/mail` | What `styles()` takes: CSS properties written in camelCase, each with a string, a number, or `null`, `undefined` or `false` to leave it out |
| `StyleDeclarations` | `voltis/mail` | What `styles()` returns, the one value a `style` attribute takes. Code is handed one, and never builds one |
| `EmbeddedContent` | `voltis/mail` | What `embed()` returns, the `cid:` address of a file carried in the email. Code is handed one, and never builds one |
| `MailEmbedOptions` | `voltis/mail` | What `embed()` takes after the path: `allowOutsideApplicationRoot` ([Attachments and images](./attachments-and-images.md)) |

---

## What each address attribute takes in a mail

| Attribute | Takes | Refused |
| --- | --- | --- |
| `href`, `src` and the other attributes that hold an address | A full URL with an `http`, `https`, `mailto` or `tel` scheme, or what `embed()` returns as the whole value | From a value: an empty address and a relative one, with `UnrenderableValueError`, and a scheme a page may not link to, which is written as `about:invalid`. The template's own text is written as it is |
| `style` | Fixed text, and what `styles()` returns | Any other value but `null`, `undefined` and `false`, with `TemplatePositionError` |

Every other place in a template takes what it takes in a page's view.

---

## A page's view in a mail, or a mail view in a page

The two kinds of view read different things, so neither renders in the other's place. A page's `View` placed in a mail view's template, or returned from a mail class's `html()`, throws `ViewKindMismatchError` from `voltis/view`:

```
The view 'OrderSummaryView' cannot be rendered in an email: its helpers read a request, and an email has none. Write this part of the email as a MailView.
```

A mail view placed in a page's view, or rendered by hand with `ViewRenderer`, is refused the same way:

```
The mail view 'OrderShippedMailView' cannot be rendered in a page: it reads what the render of an email gives it. Send it from a mail class, or write this part of the page as a View.
```

To show a mail on a page of the app's own, such as a preview of what is sent, build it with `preview()`, which hands back its HTML ([Previewing mail](./previewing-mail.md)).

---

## Related

- [Mail classes](./mail-classes.md) — the class whose `html()` returns a mail view, and where it gets its props.
- [Designing an email](./designing-an-email.md) — the example app's layout taken apart, and what holds up in mail clients.
- [Attachments and images](./attachments-and-images.md) — `embed()`, and where it reads a file from.
- [Previewing mail](./previewing-mail.md) — looking at a mail view's HTML without sending the mail.
- [Escaping](../views/escaping.md) — how every value in a template is written, in a mail as on a page.
- [Layouts and components](../views/layouts-and-components.md) — the same patterns for a page's views.
