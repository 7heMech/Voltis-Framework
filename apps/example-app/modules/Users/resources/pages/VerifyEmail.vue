<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { VerifyEmailInput } from '@modules/Users/Interface/Requests/VerifyEmailInput';
import type { VerificationCodeJson } from '@modules/Users/Interface/Resources/VerificationCodeJson';
import type { VerificationSendJson } from '@modules/Users/Interface/Resources/VerificationSendJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth, pathFromNext } from '@shared/resources/auth';
import { client } from '@shared/resources/client';
import CodeInput from '@shared/resources/components/CodeInput.vue';

// Where a signed-in user types in the code that was emailed to them.
//
// Nobody is held here: "Do this later" leaves, and the rest of the app
// works with an address that is not verified. An app that wants to insist
// puts RequireVerifiedEmailMiddleware on its routes, and the pages that
// need one then send their visitor back here.

/** How long after a code is asked for the page asks the server what became of its email. */
const READ_AGAIN_AFTER_MS = 5_000;

/** How long after a code is asked for the page offers to send another. The email is given this long to arrive. */
const OFFER_NEW_CODE_AFTER_MS = 10_000;

const route = useRoute();
const router = useRouter();

/** Where the person goes once their address is verified: the page that sent them here, or the home page. */
const pageAfterVerifying = pathFromNext(route.query.next, usersPages.home);

/** Whether another page sent the person here because it needs a verified address. */
const wasSentHere = route.query.next !== undefined;

const code = ref('');
const codeErrors = ref<readonly string[]>([]);
const isChecking = ref(false);
const isSending = ref(false);
const notice = ref<string | null>(null);
const problem = ref<string | null>(null);

/** How the code stands, as the server last said, or null when it had nothing to show. */
const codeStatus = ref<VerificationCodeJson | null>(null);

/**
 * When a code was last asked for, by this browser's clock: by sign-up,
 * which says so as it sends the person here, or by this page. It is kept
 * in the browser's history entry for the page, so a reload counts the
 * email's time to arrive from when the code was asked for, not from the
 * reload. Null when the page was opened some other way.
 */
const codeAskedForAt = ref<number | null>(readCodeAskedForAt());

/** A code was asked for, so the page says it was sent and gives the email its time to arrive. */
const wasJustAskedFor = computed(() => codeAskedForAt.value !== null);

/** The email has had its time to arrive, so the page offers to send another. */
const offersNewCode = ref(codeAskedForAt.value === null);

let readAgainTimer: ReturnType<typeof setTimeout> | undefined;
let offerNewCodeTimer: ReturnType<typeof setTimeout> | undefined;

const couldNotBeSent = computed(() => codeStatus.value?.codeState === 'send-failed');
const noLongerWorks = computed(() => codeStatus.value?.codeState === 'no-longer-usable');

/** The boxes show while there is, or may be, a code to type: one was just asked for, or the server says one works. */
const showsCodeBoxes = computed(() =>
{
    return couldNotBeSent.value === false
        && noLongerWorks.value === false
        && (wasJustAskedFor.value || codeStatus.value?.codeState === 'usable');
});

onMounted(async () =>
{
    // An address that is already verified has nothing to do here.
    if (auth.user !== null && auth.user.isEmailVerified)
    {
        await router.replace(pageAfterVerifying);

        return;
    }

    await readCodeStatus();

    if (codeAskedForAt.value !== null)
    {
        waitForTheEmail(codeAskedForAt.value);
    }
});

onUnmounted(() =>
{
    clearTimeout(readAgainTimer);
    clearTimeout(offerNewCodeTimer);
});

/**
 * Asks the server how the code stands. This is how the page learns that
 * the code's email could not be sent, whether the request that asked for
 * it tried, or a queue worker did a moment later.
 */
async function readCodeStatus(): Promise<void>
{
    try
    {
        const { data } = await client.get<{ readonly verificationCode: VerificationCodeJson | null }>('/data/users/me/verification-code');

        codeStatus.value = data.verificationCode;
    }
    catch (readError)
    {
        console.error('The verify page could not read /data/users/me/verification-code.', readError);
    }
}

/** When the history entry says a code was asked for, or null when it says nothing of one. */
function readCodeAskedForAt(): number | null
{
    const askedForAt: unknown = history.state?.codeAskedForAt;

    return typeof askedForAt === 'number' && Number.isFinite(askedForAt) ? askedForAt : null;
}

/** Records that a code was asked for now, in the page's history entry, so a reload still knows. */
function rememberCodeAskedForNow(): number
{
    const askedForAt = Date.now();

    history.replaceState({ ...history.state, codeAskedForAt: askedForAt }, '');
    codeAskedForAt.value = askedForAt;

    return askedForAt;
}

/**
 * After a code is asked for: asks once more what became of its email, by
 * when a queue worker has normally sent it, and a little later offers to
 * send another. The button is held back until then, so the email has time
 * to arrive. Both are counted from when the code was asked for, so after
 * a reload the page waits only for what is left of each.
 */
function waitForTheEmail(askedForAt: number): void
{
    clearTimeout(readAgainTimer);
    clearTimeout(offerNewCodeTimer);

    const waitedMs = Math.max(0, Date.now() - askedForAt);

    // A reload after the second read was due has just read, as it opened.
    if (waitedMs < READ_AGAIN_AFTER_MS)
    {
        readAgainTimer = setTimeout(() => void readCodeStatus(), READ_AGAIN_AFTER_MS - waitedMs);
    }

    offersNewCode.value = waitedMs >= OFFER_NEW_CODE_AFTER_MS;

    if (offersNewCode.value === false)
    {
        offerNewCodeTimer = setTimeout(() => { offersNewCode.value = true; }, OFFER_NEW_CODE_AFTER_MS - waitedMs);
    }
}

async function sendNewCode(): Promise<void>
{
    isSending.value = true;
    notice.value = null;
    problem.value = null;

    try
    {
        const response = await client.post<VerificationSendJson>('/action/users/email/verification-code');

        if (response.ok === false)
        {
            problem.value = response.error.message;

            return;
        }

        switch (response.data.outcome)
        {
            case 'requested':
                // What the server last said was about the code this one
                // replaces, so it is forgotten until the page asks again.
                codeStatus.value = null;
                codeErrors.value = [];
                waitForTheEmail(rememberCodeAskedForNow());
                break;

            case 'too-soon':
                notice.value = 'We sent a code a moment ago. You can ask for another in a couple of minutes.';
                break;

            case 'already-verified':
                await finishVerified();
                break;

            case 'send-failed':
                // The email is sent inside the request here, and could
                // not be. The code's state now says so.
                await readCodeStatus();
                break;
        }
    }
    catch (sendError)
    {
        problem.value = 'We could not ask for a code just now. Try again.';
        console.error('The verify page could not post to /action/users/email/verification-code.', sendError);
    }
    finally
    {
        isSending.value = false;
    }
}

async function checkCode(): Promise<void>
{
    isChecking.value = true;
    codeErrors.value = [];
    problem.value = null;

    try
    {
        const response = await client.post<undefined, VerifyEmailInput>('/action/users/email/verify', { code: code.value });

        if (response.ok === false)
        {
            // A wrong code, or one that no longer works: the server's
            // message says which, and whether to ask for a new one.
            codeErrors.value = response.error.fields.code ?? [response.error.message];
            code.value = '';

            await readCodeStatus();

            return;
        }

        await finishVerified();
    }
    catch (checkError)
    {
        problem.value = 'We could not check that code just now. Try again.';
        console.error('The verify page could not post to /action/users/email/verify.', checkError);
    }
    finally
    {
        isChecking.value = false;
    }
}

/** The address is verified: every page is told, and the person goes on to where they were going. */
async function finishVerified(): Promise<void>
{
    if (auth.user !== null)
    {
        auth.setUser({ ...auth.user, isEmailVerified: true });
    }

    await router.push(pageAfterVerifying);
}
</script>

<template>
    <main class="page">
        <h1>Verify your email address</h1>

        <p v-if="wasSentHere" class="notice">Verify your email address to see that page.</p>

        <!-- The code's email could not be sent: the button works at once. -->
        <template v-if="couldNotBeSent">
            <p class="problem">We couldn't send your code.</p>
            <button class="button" type="button" :disabled="isSending" @click="sendNewCode">Try again</button>
        </template>

        <!-- The code expired, or had its last wrong try. -->
        <template v-else-if="noLongerWorks">
            <p class="problem">That code no longer works.</p>
            <button class="button" type="button" :disabled="isSending" @click="sendNewCode">Send a new code</button>
        </template>

        <template v-else>
            <p v-if="wasJustAskedFor">
                We've sent a code to <strong>{{ auth.user?.email }}</strong>. Check your inbox and your spam folder.
            </p>
            <p v-else-if="showsCodeBoxes">
                Enter the code we emailed to <strong>{{ auth.user?.email }}</strong>.
            </p>
            <p v-else>
                We'll email a code to <strong>{{ auth.user?.email }}</strong> for you to type in here.
            </p>

            <form v-if="showsCodeBoxes" @submit.prevent="checkCode">
                <CodeInput v-model="code" label="Verification code" :disabled="isChecking" @complete="checkCode" />
                <span v-for="message in codeErrors" :key="message" class="field-error">{{ message }}</span>
                <button class="button" type="submit" :disabled="isChecking || code.length < 8">Verify</button>
            </form>

            <template v-if="offersNewCode">
                <p v-if="wasJustAskedFor" class="muted">Not arrived? Check your spam folder, or send a new code.</p>
                <button class="button button-quiet" type="button" :disabled="isSending" @click="sendNewCode">
                    {{ showsCodeBoxes ? 'Send a new code' : 'Send me a code' }}
                </button>
            </template>
        </template>

        <p v-if="notice" class="notice">{{ notice }}</p>
        <p v-if="problem" class="problem">{{ problem }}</p>

        <p class="page-links">
            <RouterLink :to="usersPages.home">Do this later</RouterLink>
        </p>
    </main>
</template>
