import { reactive } from 'vue';
import type { App, ComponentPublicInstance } from 'vue';
import type { RouteLocationNormalized, Router } from 'vue-router';

type UncaughtErrorState = {
    /** Whether an error no code caught has happened on this page, which shows the banner in App.vue. */
    hasOccurred: boolean;
};

/**
 * What the page does with an error no code caught.
 *
 * Each page catches the failures it expects, such as a form the server
 * refused, and says so in its own words. An error no code caught, such
 * as a mistake in a page's code or a promise nothing waited for, would
 * otherwise leave the page blank, or a button doing nothing, with the
 * error only in the browser's console. Here it is logged, and App.vue
 * shows a banner that asks the person to reload the page.
 *
 * A page whose code a new deploy removed is loaded afresh instead. Vite
 * names each built file after its content, and a deploy replaces the
 * files, so a person who opened the app before a deploy finds the next
 * page's file gone when they follow a link. The page they asked for is
 * loaded from the server, whose answer names the new files, and they
 * land where they were going. It happens at most once in ten seconds,
 * so a build with a file missing shows the banner instead of loading
 * the page again and again.
 *
 * To send these errors to an error-monitoring service as well, do it in
 * record().
 */
class UncaughtErrors
{
    private readonly state: UncaughtErrorState = reactive<UncaughtErrorState>({
        hasOccurred: false,
    });

    /** Where the time the page was last loaded afresh is kept, in the tab's session storage, which a reload keeps. */
    private static readonly LOADED_AFRESH_AT_KEY = 'uncaught-errors.loaded-afresh-at';

    /** The shortest time between two fresh loads of the page, in milliseconds. */
    private static readonly SHORTEST_TIME_BETWEEN_FRESH_LOADS_MS = 10_000;

    /**
     * The errors Vite reported as a page's code that could not be loaded.
     * Vite reports one before the code that asked for the page sees it.
     */
    private readonly failedCodeLoads = new WeakSet<object>();

    /** Whether the page is being loaded afresh. An error after that is left alone, since the page is going. */
    private isLoadingAfresh = false;

    /** Whether an error no code caught has happened on this page. */
    public get hasOccurred(): boolean
    {
        return this.state.hasOccurred;
    }

    /**
     * Listens for errors no code caught: those Vue catches in a
     * component, those the router meets while opening a page, and those
     * the browser reports for a promise nothing waited for or a script
     * that threw. Called before the router opens the first page.
     */
    public listenTo(app: App, router: Router): void
    {
        const rememberFailedCodeLoad = (event: VitePreloadErrorEvent): void =>
        {
            this.failedCodeLoads.add(event.payload);
        };

        const handleComponentError = (error: unknown, _instance: ComponentPublicInstance | null, info: string): void =>
        {
            this.handle(error, window.location.href, `Vue (${info})`);
        };

        const handleNavigationError = (error: unknown, to: RouteLocationNormalized): void =>
        {
            this.handle(error, router.resolve(to.fullPath).href, `the router, opening ${to.fullPath}`);
        };

        const handleUnwaitedRejection = (event: PromiseRejectionEvent): void =>
        {
            // The browser's own report is left out: record() logs the error once.
            event.preventDefault();
            this.handle(event.reason, window.location.href, 'a promise nothing waited for');
        };

        const handleThrownError = (event: ErrorEvent): void =>
        {
            // A script from another site that threw reaches here with no
            // error to read, and is left to the browser: it is not this
            // app's code.
            if (event.error === null || event.error === undefined)
            {
                return;
            }

            event.preventDefault();
            this.handle(event.error, window.location.href, 'a script that threw');
        };

        window.addEventListener('vite:preloadError', rememberFailedCodeLoad);
        window.addEventListener('unhandledrejection', handleUnwaitedRejection);
        window.addEventListener('error', handleThrownError);
        app.config.errorHandler = handleComponentError;
        router.onError(handleNavigationError);
    }

    /**
     * Loads `pageAddress` afresh when `error` is a page's code that
     * could not be loaded, and otherwise records it. Once the page is
     * being loaded afresh, nothing more is done.
     */
    private handle(error: unknown, pageAddress: string, source: string): void
    {
        if (this.isLoadingAfresh)
        {
            return;
        }

        const isFailedCodeLoad = typeof error === 'object' && error !== null && this.failedCodeLoads.has(error);

        if (isFailedCodeLoad && this.loadAfresh(pageAddress))
        {
            return;
        }

        this.record(error, source);
    }

    /**
     * Loads `pageAddress` from the server, unless the page was loaded
     * afresh in the last ten seconds, or the tab's storage cannot keep the
     * time of this load: either way, a file still missing could load the
     * page again and again. Answers whether the page is being loaded.
     */
    private loadAfresh(pageAddress: string): boolean
    {
        const now = Date.now();

        try
        {
            const loadedAfreshAt = Number(window.sessionStorage.getItem(UncaughtErrors.LOADED_AFRESH_AT_KEY));

            if (now - loadedAfreshAt < UncaughtErrors.SHORTEST_TIME_BETWEEN_FRESH_LOADS_MS)
            {
                return false;
            }

            window.sessionStorage.setItem(UncaughtErrors.LOADED_AFRESH_AT_KEY, String(now));
        }
        catch (storageError)
        {
            console.error('The tab\'s storage could not keep the time the page was loaded afresh, so it was not loaded afresh.', storageError);

            return false;
        }

        this.isLoadingAfresh = true;
        window.location.assign(pageAddress);

        return true;
    }

    /** Logs `error`, with where it came from, and shows the banner. */
    private record(error: unknown, source: string): void
    {
        console.error(`An error no code caught, from ${source}:`, error);
        this.state.hasOccurred = true;
    }
}

export const uncaughtErrors = new UncaughtErrors();
