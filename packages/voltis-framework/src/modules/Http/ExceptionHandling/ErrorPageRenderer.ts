/**
 * Renders the framework's built-in HTML error page — the non-JSON branch of
 * negotiated error rendering. Deliberately minimal: a status, a message, and
 * (for validation failures) the per-field error list. Self-contained markup
 * with a small inline style and no external assets.
 *
 * It never emits a stack trace or any internal detail — debug/diagnostic
 * error pages are a separate, future concern. Every interpolated value is
 * HTML-escaped: messages and validation field names are user-influenced, so
 * an unescaped page would be an XSS vector.
 */
export class ErrorPageRenderer
{
    public static render(
        status: number,
        message: string,
        errors?: Readonly<Record<string, string[]>>
    ): string
    {
        const safeMessage = ErrorPageRenderer.escapeHtml(message);
        const fieldList = errors === undefined ? "" : ErrorPageRenderer.renderFieldList(errors);

        return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${status}</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center;
       font: 16px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
       background: #f6f7f9; color: #1a1a1a; }
.card { max-width: 36rem; padding: 2.5rem; }
h1 { margin: 0 0 .25rem; font-size: 3rem; font-weight: 700; }
p { margin: 0; color: #555; }
ul { margin: 1rem 0 0; padding-left: 1.25rem; color: #555; }
li { margin: .25rem 0; }
strong { color: #1a1a1a; }
@media (prefers-color-scheme: dark) {
  body { background: #111; color: #f0f0f0; } p, ul { color: #aaa; } strong { color: #f0f0f0; }
}
</style>
</head>
<body>
<div class="card">
<h1>${status}</h1>
<p>${safeMessage}</p>${fieldList}
</div>
</body>
</html>`;
    }

    private static renderFieldList(errors: Readonly<Record<string, string[]>>): string
    {
        const items: string[] = [];

        // `Object.keys` yields only own enumerable keys, so hazardous names
        // (`__proto__`, `constructor`) are treated as ordinary field labels,
        // never as prototype access.
        for (const field of Object.keys(errors))
        {
            const fieldMessages = errors[field] ?? [];
            const safeField = ErrorPageRenderer.escapeHtml(field);
            const safeMessages = fieldMessages
                .map((fieldMessage) => ErrorPageRenderer.escapeHtml(fieldMessage))
                .join(", ");

            items.push(`<li><strong>${safeField}</strong>: ${safeMessages}</li>`);
        }

        if (items.length === 0)
        {
            return "";
        }

        return `\n<ul>${items.join("")}</ul>`;
    }

    private static escapeHtml(value: string): string
    {
        return value
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }
}
