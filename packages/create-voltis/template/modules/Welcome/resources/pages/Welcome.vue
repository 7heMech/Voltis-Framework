<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { WelcomeJson } from '@modules/Welcome/Interface/Resources/WelcomeJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import logoUrl from '@modules/Welcome/resources/assets/voltis-logo.png';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';

/**
 * TODO (before launch): this is the starter's front page. Replace it with
 * your app's own home page.
 */

// The framework's documentation and its source, each opened in a tab of its own so the app stays open.
const documentationUrl = 'https://voltis.io/docs';
const repositoryUrl = 'https://github.com/PointOneLabs/Voltis-Framework';

// What the server says about the application, read once the page is shown.
const welcome = ref<WelcomeJson | null>(null);
const couldNotLoad = ref(false);

onMounted(async () =>
{
    try
    {
        const { data: loadedWelcome } = await client.get<WelcomeJson>('/data/welcome');

        welcome.value = loadedWelcome;
    }
    catch (loadError)
    {
        couldNotLoad.value = true;
        console.error('The welcome page could not read /data/welcome.', loadError);
    }
});
</script>

<template>
    <main class="welcome">
        <svg
            class="welcome-curves"
            viewBox="0 0 1200 600"
            preserveAspectRatio="none"
            stroke="url(#welcome-curve-gradient)"
            aria-hidden="true"
        >
            <defs>
                <linearGradient id="welcome-curve-gradient" gradientUnits="userSpaceOnUse" x1="380" y1="600" x2="1200" y2="120">
                    <stop class="gradient-start" offset="0" />
                    <stop class="gradient-end" offset="1" />
                </linearGradient>
                <linearGradient id="welcome-icon-gradient" gradientUnits="userSpaceOnUse" x1="3" y1="3" x2="21" y2="21">
                    <stop class="gradient-start" offset="0" />
                    <stop class="gradient-end" offset="1" />
                </linearGradient>
            </defs>
            <path d="M380 600 C 640 420, 900 400, 1200 120" />
            <path d="M460 600 C 700 460, 940 440, 1200 220" />
            <path d="M560 600 C 780 500, 980 480, 1200 330" />
            <path d="M700 600 C 860 540, 1020 520, 1200 440" />
        </svg>

        <div class="welcome-content">
            <header class="brand">
                <img class="brand-mark" :src="logoUrl" alt="" width="88" height="88">
                <div>
                    <p class="brand-name">Voltis</p>
                    <p class="brand-tagline">The modern web framework</p>
                </div>
            </header>

            <section class="hero">
                <h1>Your application is running.</h1>
                <p v-if="welcome" class="hero-lead">
                    <strong>{{ welcome.applicationName }}</strong> is being served in
                    <span class="hero-environment">{{ welcome.environment }}</span>, and this page was built by Vite.
                </p>
                <p v-else-if="couldNotLoad" class="hero-lead">
                    This page is showing, but the server did not answer <code>/data/welcome</code>. Its terminal says why.
                </p>
                <p v-else class="hero-lead">
                    Asking the server about the application…
                </p>

                <div class="hero-actions">
                    <a class="hero-button docs-button" :href="documentationUrl" target="_blank" rel="noopener noreferrer">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M4 18.5v-13A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5Z" />
                            <path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" />
                        </svg>
                        Read the docs
                        <span class="visually-hidden">(opens in a new tab)</span>
                    </a>

                    <a class="hero-button github-button" :href="repositoryUrl" target="_blank" rel="noopener noreferrer">
                        <svg viewBox="0 0 16 16" aria-hidden="true">
                            <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
                        </svg>
                        View on GitHub
                        <span class="visually-hidden">(opens in a new tab)</span>
                    </a>

                    <!-- The users module's pages: signing up, in and out. -->
                    <p v-if="auth.user" class="hero-links">
                        Signed in as {{ auth.user.email }} ·
                        <RouterLink :to="usersPages.profile">Your profile</RouterLink>
                    </p>
                    <p v-else class="hero-links">
                        <RouterLink :to="usersPages.signIn">Sign in</RouterLink> ·
                        <RouterLink :to="usersPages.signUp">Create an account</RouterLink>
                    </p>
                </div>
            </section>

            <section class="cards">
                <article class="card">
                    <svg class="card-icon" viewBox="0 0 24 24" stroke="url(#welcome-icon-gradient)" aria-hidden="true">
                        <path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z" />
                    </svg>
                    <h2>This page</h2>
                    <p>A Vue page. Change it while <code>bun run dev</code> runs and the browser shows the change at once.</p>
                    <p class="card-path">modules/Welcome/resources/pages/Welcome.vue</p>
                </article>

                <article class="card">
                    <svg class="card-icon" viewBox="0 0 24 24" stroke="url(#welcome-icon-gradient)" aria-hidden="true">
                        <path d="M12 3 3 8l9 5 9-5-9-5Z" />
                        <path d="m3 12.5 9 5 9-5" />
                        <path d="m3 17 9 5 9-5" />
                    </svg>
                    <h2>Its routes</h2>
                    <p>The server answers this address with the shell the Vue application starts in. Each module keeps its own routes.</p>
                    <p class="card-path">modules/Welcome/Interface/Routes/welcome.routes.ts</p>
                </article>

                <article class="card">
                    <svg class="card-icon" viewBox="0 0 24 24" stroke="url(#welcome-icon-gradient)" aria-hidden="true">
                        <path d="M8.5 7 4 12l4.5 5" />
                        <path d="M15.5 7 20 12l-4.5 5" />
                        <path d="m13.5 5-3 14" />
                    </svg>
                    <h2>Its data</h2>
                    <p>The name above came from the server, as JSON, read with the client every page shares.</p>
                    <p class="card-path">GET /data/welcome</p>
                </article>

                <article class="card">
                    <svg class="card-icon" viewBox="0 0 24 24" stroke="url(#welcome-icon-gradient)" aria-hidden="true">
                        <path d="m5 7 5 5-5 5" />
                        <path d="M12.5 17H19" />
                    </svg>
                    <h2>Your first module</h2>
                    <p>Build it beside this one. The generators write the files a module is made of, each in its place.</p>
                    <p class="card-path">bun voltis create:controller</p>
                </article>
            </section>

            <section class="next-steps" aria-labelledby="next-steps-heading">
                <h2 id="next-steps-heading">What to do next</h2>
                <ol>
                    <li>
                        <strong>Connect a database.</strong>
                        Fill in the <code>DB_</code> settings in <code>.env</code>, then open
                        <RouterLink :to="usersPages.signIn">Sign in</RouterLink>, which lists anything left to set up.
                    </li>
                    <li>
                        <strong>Build your app in modules of its own,</strong>
                        beside this one. Each keeps its pages, routes and data together, as <code>modules/Welcome</code> does.
                    </li>
                    <li>
                        <strong>Give your home page the address <code>/</code>.</strong>
                        Delete <code>modules/Welcome</code> and its line in <code>shared/resources/router.ts</code>, which
                        frees the address, then route your own page to it.
                    </li>
                </ol>
                <p class="next-steps-docs">
                    The <a :href="documentationUrl" target="_blank" rel="noopener noreferrer">documentation</a> covers each
                    step, and everything after it.
                </p>
            </section>
        </div>
    </main>
</template>

<!--
    The page is set in Inter, loaded from the typeface's own site. Until it
    arrives, and when it cannot be reached, the page uses the system's font.
-->
<style>
@import url('https://rsms.me/inter/inter.css');
</style>

<style scoped>
/* Every colour the page uses is one of these, so restyling it starts here. */
.welcome {
    --welcome-primary: #3B82F6;
    --welcome-accent: #8B5CF6;
    --welcome-highlight: #06B6D4;
    --welcome-soft: #EDE9FE;
    --welcome-surface: #F8FAFC;
    --welcome-card: #FFFFFF;
    --welcome-text: #0F172A;
    --welcome-muted: #5B6178;
    --welcome-tagline: #6E6A93;
    --welcome-on-primary: #FFFFFF;
    --welcome-font: 'InterVariable', 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;

    position: relative;
    min-height: 100vh;
    overflow: hidden;
    color: var(--welcome-text);
    font-family: var(--welcome-font);
    /* The page is light whatever the visitor's system prefers. */
    color-scheme: light;
    background:
        radial-gradient(60rem 36rem at 8% -12%, color-mix(in srgb, var(--welcome-primary) 16%, transparent), transparent 62%),
        radial-gradient(54rem 34rem at 100% 0%, color-mix(in srgb, var(--welcome-accent) 18%, transparent), transparent 60%),
        radial-gradient(40rem 26rem at 70% 100%, color-mix(in srgb, var(--welcome-highlight) 8%, transparent), transparent 65%),
        var(--welcome-surface);
}

.welcome-curves {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
}

.welcome-curves path {
    fill: none;
    stroke-width: 1;
    opacity: 0.22;
    vector-effect: non-scaling-stroke;
}

.gradient-start {
    stop-color: var(--welcome-primary);
}

.gradient-end {
    stop-color: var(--welcome-accent);
}

.welcome-content {
    position: relative;
    max-width: 64rem;
    margin: 0 auto;
    padding: 4.5rem 1.5rem 4rem;
}

.brand {
    display: flex;
    align-items: center;
    gap: 1.25rem;
}

.brand-mark {
    display: block;
    width: 5.5rem;
    height: 5.5rem;
    filter: drop-shadow(0 0.75rem 1.5rem color-mix(in srgb, var(--welcome-accent) 28%, transparent));
}

.brand-name {
    margin: 0;
    font-size: 3.25rem;
    font-weight: 800;
    line-height: 1;
    letter-spacing: -0.035em;
}

.brand-tagline {
    margin: 0.6rem 0 0;
    font-size: 0.8125rem;
    font-weight: 600;
    letter-spacing: 0.28em;
    text-transform: uppercase;
    color: var(--welcome-tagline);
}

.hero {
    margin-top: 4rem;
    max-width: 44rem;
}

.hero h1 {
    margin: 0;
    font-size: clamp(2rem, 5vw, 3rem);
    font-weight: 700;
    line-height: 1.1;
    letter-spacing: -0.03em;
}

.hero-lead {
    margin: 1.25rem 0 0;
    font-size: 1.125rem;
    line-height: 1.6;
    color: var(--welcome-muted);
}

.hero-lead strong {
    font-weight: 600;
    color: var(--welcome-text);
}

.hero-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 1rem 1.5rem;
    margin-top: 1.75rem;
}

.hero-button {
    display: inline-flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.75rem 1.3rem;
    border: 1px solid transparent;
    border-radius: 0.875rem;
    font-size: 0.9375rem;
    font-weight: 600;
    text-decoration: none;
    transition: transform 150ms ease, box-shadow 150ms ease;
}

.hero-button:hover {
    transform: translateY(-1px);
}

.hero-button:focus-visible {
    outline: 2px solid var(--welcome-accent);
    outline-offset: 3px;
}

.hero-button svg {
    flex-shrink: 0;
    width: 1.1rem;
    height: 1.1rem;
}

.docs-button {
    color: var(--welcome-on-primary);
    background: linear-gradient(135deg, var(--welcome-primary), var(--welcome-accent));
    box-shadow: 0 0.6rem 1.5rem color-mix(in srgb, var(--welcome-accent) 30%, transparent);
}

.docs-button:hover {
    box-shadow: 0 0.85rem 2rem color-mix(in srgb, var(--welcome-accent) 38%, transparent);
}

.docs-button svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
}

.github-button {
    color: var(--welcome-text);
    border-color: color-mix(in srgb, var(--welcome-text) 12%, transparent);
    background: var(--welcome-card);
    box-shadow:
        0 1px 2px color-mix(in srgb, var(--welcome-text) 6%, transparent),
        0 0.6rem 1.5rem color-mix(in srgb, var(--welcome-primary) 8%, transparent);
}

.github-button:hover {
    box-shadow:
        0 1px 2px color-mix(in srgb, var(--welcome-text) 6%, transparent),
        0 0.85rem 2rem color-mix(in srgb, var(--welcome-primary) 14%, transparent);
}

.github-button svg {
    fill: currentColor;
}

.hero-links {
    margin: 0;
    font-size: 1rem;
    color: var(--welcome-muted);
}

.hero-links a {
    font-weight: 600;
    color: var(--welcome-primary);
}

.hero-environment {
    display: inline-block;
    padding: 0.05rem 0.6rem;
    border-radius: 999px;
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--welcome-accent);
    background: var(--welcome-soft);
}

.cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1.25rem;
    margin-top: 3.5rem;
}

.card {
    padding: 1.75rem;
    border: 1px solid color-mix(in srgb, var(--welcome-text) 8%, transparent);
    border-radius: 1.5rem;
    background: color-mix(in srgb, var(--welcome-card) 86%, transparent);
    box-shadow:
        0 1px 2px color-mix(in srgb, var(--welcome-text) 4%, transparent),
        0 1rem 2.5rem color-mix(in srgb, var(--welcome-primary) 8%, transparent);
    backdrop-filter: blur(12px);
}

.card-icon {
    display: block;
    width: 2rem;
    height: 2rem;
    fill: none;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
}

.card h2 {
    margin: 1.25rem 0 0;
    font-size: 1.125rem;
    font-weight: 600;
    letter-spacing: -0.01em;
}

.card p {
    margin: 0.5rem 0 0;
    font-size: 0.9375rem;
    line-height: 1.6;
    color: var(--welcome-muted);
}

.card .card-path {
    margin-top: 1.25rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.8125rem;
    color: var(--welcome-primary);
    overflow-wrap: anywhere;
}

.welcome code {
    padding: 0.1rem 0.35rem;
    border-radius: 0.375rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.875em;
    white-space: nowrap;
    color: var(--welcome-text);
    background: color-mix(in srgb, var(--welcome-accent) 10%, transparent);
}

.next-steps {
    margin-top: 3.5rem;
    max-width: 44rem;
    font-size: 0.9375rem;
    line-height: 1.7;
    color: var(--welcome-muted);
}

.next-steps h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--welcome-text);
}

.next-steps ol {
    margin: 0.75rem 0 0;
    padding-left: 1.25rem;
}

.next-steps li + li {
    margin-top: 0.6rem;
}

.next-steps li::marker {
    font-weight: 600;
    color: var(--welcome-accent);
}

.next-steps strong {
    font-weight: 600;
    color: var(--welcome-text);
}

.next-steps a {
    font-weight: 600;
    color: var(--welcome-primary);
}

.next-steps .next-steps-docs {
    margin: 1rem 0 0;
}

.visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
}

@media (prefers-reduced-motion: reduce) {
    .hero-button {
        transition: none;
    }

    .hero-button:hover {
        transform: none;
    }
}

@media (max-width: 40rem) {
    .welcome-content {
        padding-top: 3rem;
    }

    .cards {
        grid-template-columns: minmax(0, 1fr);
    }

    .brand-mark {
        width: 4rem;
        height: 4rem;
    }

    .brand-name {
        font-size: 2.5rem;
    }

    .brand-tagline {
        letter-spacing: 0.2em;
    }
}
</style>
