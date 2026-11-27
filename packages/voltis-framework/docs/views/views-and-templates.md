# Views and templates

A view extends `View` from `voltis/view`, takes its data as `props`, and returns an `html` template from `render()`. A controller answers with it through `response.view()`.

```typescript
// modules/Calendar/Interface/Views/EventView.ts
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';
import type { CalendarEventDto } from '@modules/Calendar/Application/DTOs/CalendarEventDto';

type EventViewProps = {
    readonly event: CalendarEventDto;
};

export class EventView extends View<EventViewProps>
{
    public render(): Template
    {
        return html`
            <article class="event">
                <h1>${ this.props.event.title }</h1>
                <p>${ this.props.event.location }</p>
            </article>
        `;
    }
}
```

```typescript
// modules/Calendar/Interface/Controllers/EventController.ts, in an action
return context.response.view(EventView, { event });
```

`response.view()` renders the view at the call and sends it as `text/html; charset=utf-8`, with a status as its last argument when it is not `200`.

---

## Props

A view's props are its only input. A view is built with a plain `new`, never through the container, so it takes no constructor dependencies: whatever it shows arrives in its props, read through `this.props`.

The class and its props are given together, so the compiler refuses a missing or a misspelt prop at the call. A view that needs no data extends `View` alone and is given alone:

```typescript
export class HomeView extends View
{
    public render(): Template
    {
        return html`<h1>Welcome</h1>`;
    }
}

return context.response.view(HomeView);
return context.response.view(MaintenanceView, HttpStatus.SERVICE_UNAVAILABLE);   // a view with no props, and a status
```

Props given to a view that takes none, and no props given to one that needs them, are compile errors too.

---

## Values in a template

A value is written with `${ … }`, and is escaped for the place it sits in:

```typescript
html`
    <p class="${ this.props.tone }">${ this.props.message }</p>
    <a href="${ this.props.profileUrl }">Profile</a>
`
```

- **Text and numbers** are written escaped, between tags and in a quoted attribute alike.
- **`null`, `undefined` and `false` write nothing,** which is how a condition is written:

  ```typescript
  html`${ this.props.notice === null ? null : html`<p class="notice">${ this.props.notice }</p>` }`
  ```

- **`true` is refused,** since it has no text to write. Write `condition ? content : null`, never `condition && content`, whose `false` would be fine but whose `true` is not.
- **Arrays** write each item in turn, which is how a list is written:

  ```typescript
  html`
      <ul>
          ${ this.props.events.map((event) => html`<li>${ event.title }</li>`) }
      </ul>
  `
  ```

- **A template, a view, or the HTML a helper returns** is written as HTML, between tags.

What each place takes, every place a value is refused, and how URLs are checked are on [Escaping](./escaping.md).

### A template is a whole piece of HTML

Each `html` template is read as HTML on its own: it may not end inside a tag, an attribute or a comment, or leave an element such as `<svg>` open. A template nested in another is compiled for the place it is placed in, so a piece meant for inside an `<svg>` is read as SVG.

A template is checked the first time it renders, and the check is kept, so later renders follow the compiled steps. A template that cannot be compiled throws `TemplatePositionError` at that first render, inside the handler, naming the view and quoting the text near the problem.

---

## Placing one view in another

A view is placed in a template like any value, by building it there:

```typescript
html`
    <section class="events">
        ${ this.props.events.map((event) => new EventCardView({ event })) }
    </section>
`
```

A view placed this way is a component: it renders its own template where it is placed. See [Layouts and components](./layouts-and-components.md).

## Returning a layout

`render()` may return another view instead of a template. That is how a page sits in a layout: the page returns the layout, with its own content as a prop, and the layout renders around it.

```typescript
export class EventView extends View<EventViewProps>
{
    public render(): SiteLayout
    {
        return new SiteLayout({
            title: this.props.event.title,
            content: html`
                <h1>${ this.props.event.title }</h1>
            `,
        });
    }
}
```

Declare `render()` with the layout's own type, `render(): SiteLayout`, or `Template | SiteLayout` when it returns either. Not `render(): View`: a bare `View` means a view that takes no props, so a layout with props is not one.

---

## Rendering outside a request

`ViewRenderer` renders a view, or a template, to a string. Inject it to render where there is no response to send, in a command or a job:

```typescript
// Illustrative — modules/Shop/Application/Jobs/PrintReceiptJob.ts; ReceiptPrinter is the app's own
public constructor(private readonly views: ViewRenderer, private readonly printer: ReceiptPrinter)
{
    super();
}

public async handle(): Promise<void>
{
    const receiptHtml = this.views.render(new ReceiptView({ order: this.payload.order }));

    await this.printer.print(receiptHtml);
}
```

Such a render has no request behind it, so the helpers that read one throw `ViewHelperUnavailableError`: the form helpers (`old()`, `errors()`, `csrfInputField()`, `csrfMetaTag()`) and the link helpers (`route()`, `url()`). Hand a link to such a view as a prop. `sanitise()`, `jsonDataBlock()`, `attributes()` and stacks work there.

An email is not rendered this way. Its HTML body is a mail view, which extends `MailView` from `voltis/mail` and is sent with its mail class, and its link helpers work with no request ([Mail views](../mail/mail-views.md)). The types refuse a mail view handed to `ViewRenderer.render()`, and past a cast it is refused with `ViewKindMismatchError`, as a page's view placed inside a mail view is.

---

## Writing a template

These are the house style for views. The engine treats a template the same way however it is laid out.

**Indent the HTML as in a well-kept HTML file,** with nested elements a level deeper and multi-line CSS, never flush left. A whole page starts `` html` `` on the `return` line, as the examples on these pages do. The indentation is sent with the response, and a browser ignores it, apart from inside a `<pre>` or a `<textarea>` and inside an element's own text, so keep an element whose text holds a value on one line: `<h1>${ title }</h1>`.

**Write a value as `${ value }`,** with a space inside the braces. In a template that is mostly HTML, the spaces make each value easy to spot. A team that wants it enforced can scope ESLint's `template-curly-spacing` rule, set to `"always"`, to the views folders:

```javascript
// eslint.config.mjs
{
    files: ['**/Interface/Views/**/*.ts'],
    rules: { 'template-curly-spacing': ['error', 'always'] },
},
```

A formatter that rewrites the spacing inside template expressions undoes it, so check yours before turning the rule on.

**Your editor may show a template as a plain string.** Many editors do not highlight the HTML inside an `` html`…` `` template on their own. To have it highlighted, look in your editor's settings, or its extensions, for support for HTML in tagged template literals. Voltis recommends no particular extension: choose one you trust, as you would any extension.

### A view's name in a production build

A minified build shortens class names, so an error message or a log line names a view by its mangled name. A view whose name an operator would want to read in production can declare it:

```typescript
export class CartView extends View<CartViewProps>
{
    public static readonly displayName: string = 'CartView';
    // ...
}
```

It is optional, and a view that leaves it out works the same.

---

## Related

- [Layouts and components](./layouts-and-components.md) — a layout around a page, components, and stacks.
- [Escaping](./escaping.md) — what each place in a template takes, and every place a value is refused.
- [Keeping views simple](./keeping-views-simple.md) — what to move out of a `render()` that has grown.
- [Response](../core-concepts/http/response.md#html-from-a-view) — `response.view()`, and why `response.html()` is not the way to send a page.
- [Errors](./errors.md) — `TemplatePositionError`, `UnrenderableValueError` and the rest.
- [Mail views](../mail/mail-views.md) — an email's HTML body, written as a view on the `MailView` base.
