# Views

A view is a page, or a piece of one, rendered as HTML on the server. It is a class that takes its data as props and returns an `html` template, and every value it writes is escaped for the place it sits in, so a visitor's text never becomes markup or script.

```typescript
// modules/Shop/Interface/Views/CartView.ts
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type CartViewProps = {
    readonly ownerName: string;
    readonly itemCount: number;
};

export class CartView extends View<CartViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Your cart</title>
                </head>
                <body>
                    <h1>${ this.props.ownerName }'s cart</h1>
                    <p>${ this.props.itemCount } items</p>
                </body>
            </html>
        `;
    }
}
```

```typescript
// in a controller action
return context.response.view(CartView, { ownerName: cart.ownerName, itemCount: cart.items.length });
```

A Vue single-page application is how Voltis builds a front end by default, and [The front end](../frontend/index.md) teaches it. Views are for pages the server renders whole: a page that needs no JavaScript application, a form that posts and redirects, the app's error pages, and the shell a Vue app starts in. One app can use both.

---

## Where views live

**`resources/` is everything the browser runs; `Interface/Views/` is everything the server renders.**

```tree
modules/Shop/
  Interface/
    Views/
      CartView.ts              ← a page
      Components/
        CartLineView.ts        ← a piece several pages place
  resources/                   ← browser code: Vue pages and components, built by Vite
shared/
  Interface/
    Views/
      Layouts/SiteLayout.ts    ← the layout several modules' pages share
      Errors/NotFoundView.ts   ← an error view the HTTP kernel maps
      AppShellView.ts          ← the shell a Vue application starts in
```

- A module can have either folder, or both. A pure Vue app's modules have `resources/` and often no `Interface/Views/` beside the shared shell; a server-rendered app's modules may have no `.vue` file at all.
- A view in a module is that module's. A layout, an error view or anything several modules render goes in `shared/Interface/Views/`.
- `resources/` is not `Interface/Resources/`, which holds the [API resources](../core-concepts/http/resources.md) that shape JSON.
- One view per file, named after the class, with a `View` suffix (`CartView`); a layout takes a `Layout` suffix (`SiteLayout`).

### A mail view

An email's HTML body is a view too. A mail view extends `MailView` from `voltis/mail`, and is written with the same `html` tag and escaped the same way, but it lives beside its mail class, in a module's `Application/Mail/Views/`, since mail is sent from handlers, listeners and jobs, which never import `Interface/`. It has helpers of its own, links that are always full URLs, `styles()` and `embed()`, and none of a page's: no form or CSRF helpers, no `assets()`, no stacks. A page's view placed in a mail view, or a mail view in a page, is refused. [Mail views](../mail/mail-views.md) teaches them.

---

## A quick tour

- **A view** extends `View<Props>` and returns `` html`…` `` from `render()`. [Views and templates](./views-and-templates.md)
- **A layout** is a view a page returns from its own `render()`, with the page's content as a prop; a component is a view placed inside another's template. [Layouts and components](./layouts-and-components.md)
- **Every value is escaped** by where it sits: as text, in an attribute, in a URL. A value where none can be written safely is refused the first time the template renders. [Escaping](./escaping.md)
- **HTML a visitor wrote** is cleaned with `this.sanitise()` before it is shown. [Sanitising HTML](./sanitising-html.md)
- **A form** posts, and a failed validation sends the browser back with the input and the errors. [Forms](./forms.md)
- **Links** are built with `this.route()` and `this.url()`. [Links and redirects](./links-and-redirects.md)
- **Error pages** are views too, mapped to a status on the HTTP kernel. [Error pages](./error-pages.md)

## The helpers a view has

| Helper | Writes | Page |
| --- | --- | --- |
| `this.sanitise(html, policy?)` | HTML a visitor wrote, cleaned | [Sanitising HTML](./sanitising-html.md) |
| `this.jsonDataBlock(id, data)` | Data for the page's scripts, as a JSON block | [Escaping](./escaping.md#data-for-a-script) |
| `this.attributes(map)` | Attributes that are there only some of the time | [Escaping](./escaping.md#attributes-that-come-and-go) |
| `this.old(field)`, `this.errors(field)` | A form's input and messages after a failed validation | [Forms](./forms.md) |
| `this.csrfInputField()`, `this.csrfMetaTag()` | The session's CSRF token | [Forms](./forms.md#the-csrf-token) |
| `this.route(name, parameters?, options?)`, `this.url(path, query?, options?)` | Links | [Links and redirects](./links-and-redirects.md) |
| `this.stack(name)`, `this.pushTo(name, content)` | A place in the layout, and what a component adds to it | [Layouts and components](./layouts-and-components.md#stacks) |
| `this.assets(entry)` | The tags that load a front-end entry | [Assets and Vite](../frontend/assets-and-vite.md) |

`html` and `raw()` are imported from `voltis/view`. `raw()` marks a string as HTML to write as it is, for HTML the app already trusts.

---

## Pages

- [Views and templates](./views-and-templates.md) — writing a view: props, values, conditions and lists, placing one view in another, rendering outside a request.
- [Layouts and components](./layouts-and-components.md) — a layout around a page, components, and stacks.
- [Keeping views simple](./keeping-views-simple.md) — what belongs in a view, and where the rest goes.
- [Escaping](./escaping.md) — what each place in a template takes, every refusal, URLs, data for a script.
- [Sanitising HTML](./sanitising-html.md) — showing HTML a visitor wrote, and sanitisation policies.
- [Security](./security.md) — what is automatic, where escaping is the app's job, and the content security policy.
- [Forms](./forms.md) — a form's round trip, the form helpers, the CSRF token, and forms that update or delete.
- [Links and redirects](./links-and-redirects.md) — building links, full URLs, and where a redirect goes.
- [Error pages](./error-pages.md) — the app's own pages for an error status.
- [Errors](./errors.md) — the `ViewError` family.
