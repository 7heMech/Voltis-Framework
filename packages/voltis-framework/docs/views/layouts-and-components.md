# Layouts and components

A **layout** is the frame pages share: the document, the `<head>`, the header and footer. A **component** is a piece several pages place, such as a card or a form field. Both are ordinary views.

---

## A layout

A layout takes the page's content as a prop, a `Template`, and writes it where the page goes:

```typescript
// shared/Interface/Views/Layouts/SiteLayout.ts
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type SiteLayoutProps = {
    readonly title: string;
    readonly content: Template;
};

export class SiteLayout extends View<SiteLayoutProps>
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
                    <link rel="stylesheet" href="/css/site.css">
                    ${ this.stack('head') }
                </head>
                <body>
                    <header class="site-header">
                        <a href="${ this.route('home') }">Home</a>
                    </header>
                    <main>
                        ${ this.props.content }
                    </main>
                    ${ this.stack('scripts') }
                </body>
            </html>
        `;
    }
}
```

A page returns the layout from its own `render()`, and declares the layout as its return type:

```typescript
// modules/Calendar/Interface/Views/CalendarView.ts
export class CalendarView extends View<CalendarViewProps>
{
    public render(): SiteLayout
    {
        return new SiteLayout({
            title: 'Calendar',
            content: html`
                <h1>Calendar</h1>
                ${ this.props.events.map((event) => new EventCardView({ event })) }
            `,
        });
    }
}
```

A layout can return a layout of its own in turn, such as an account area's layout returning the site's.

---

## A component

A component is a view built where it is placed. Its props are what it needs to draw itself:

```typescript
// modules/Calendar/Interface/Views/Components/EventCardView.ts
type EventCardViewProps = {
    readonly event: CalendarEventDTO;
};

export class EventCardView extends View<EventCardViewProps>
{
    public render(): Template
    {
        return html`
            <article class="event-card">
                <h2>${ this.props.event.title }</h2>
                <p>${ this.props.event.startsAt }</p>
            </article>
        `;
    }
}
```

```typescript
html`${ this.props.events.map((event) => new EventCardView({ event })) }`
```

A component used by one module's pages lives in that module's `Interface/Views/`, in a `Components/` folder when there are several; one several modules use lives in `shared/Interface/Views/`.

---

## Stacks

A stack is a place a layout marks, that any view rendered in the same page can add to. It is how a component brings its own stylesheet or script, from wherever it sits in the page, into the `<head>` or the end of the `<body>`.

The layout above places two: `${ this.stack('head') }` inside `<head>`, and `${ this.stack('scripts') }` at the end of `<body>`. A component pushes to them from its `render()`:

```typescript
export class EventCardView extends View<EventCardViewProps>
{
    public render(): Template
    {
        this.pushTo('head', html`<link rel="stylesheet" href="/css/event-card.css">`);
        this.pushTo('scripts', html`<script type="module" src="/js/event-card.js"></script>`);

        return html`
            <article class="event-card">
                <h2>${ this.props.event.title }</h2>
            </article>
        `;
    }
}
```

- **A push is written once,** however many times it is pushed. Twenty cards on a page add their stylesheet once. Pushes are matched by the HTML they render to, so two pushes that differ at all are both written.
- **Everything pushed is written at the stack's place, in the order it was pushed,** whether the push happens before or after that place in the page. A page renders whole before it is sent, so a push from the `<body>` still reaches the `<head>`.
- **A push is rendered as the rest of the page is.** Its values are escaped, and a `<script>`, a `<style>` or a stylesheet `<link>` in it carries the request's [nonce](./security.md#the-nonce).
- **A push takes an `html` template, or the HTML a helper returns,** such as `this.assets(…)` or `this.csrfMetaTag()`.

The rules, each enforced with `ViewStackError` and its `reason`:

- **A push to a stack no view in the page places throws**, since the content would be lost (`nothing-placed`).
- **Each stack is placed once in a page** (`placed-twice`).
- **A stack is placed between tags,** such as inside `<head>` or at the end of `<body>`, never in an attribute, a `<title>` or a `<textarea>` (`not-between-tags`), and not inside SVG, MathML or a `<noscript>` (`placed-inside-svg-math-or-noscript`).
- **A stack is placed in a view's own template,** not in content that is pushed (`placed-in-pushed-content`).
- **A stack's name is text that is not empty**, such as `'head'` (`invalid-name`).

### A stylesheet in the layout, or in a push

A stylesheet every page uses belongs in the layout, or in the layout's front-end entry. A stylesheet only some pages use belongs in a push from the component that needs it, so a page without the component does not load it.

The same goes for a front-end entry a component loads with [`assets()`](../frontend/assets-and-vite.md): push its tags to the head's stack, so they land in the `<head>` and are written once.

```typescript
this.pushTo('head', html`${ this.assets('modules/Calendar/resources/event-map.ts') }`);
```

---

## Related

- [Views and templates](./views-and-templates.md) — writing a view, props, and returning a layout.
- [Keeping views simple](./keeping-views-simple.md) — when to split a view into components.
- [Assets and Vite](../frontend/assets-and-vite.md) — loading a front-end entry from a layout or a component, and where its tags land.
- [Security — The nonce](./security.md#the-nonce) — why the tags a push holds still run under a content security policy.
- [Errors — Helpers](./errors.md#helpers) — `ViewStackError` and its reasons.
