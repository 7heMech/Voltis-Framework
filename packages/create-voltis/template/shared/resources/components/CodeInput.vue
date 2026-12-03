<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

// The boxes a mailed code is typed into: two groups of four, as the email
// shows it. The page's `v-model` holds the characters typed so far, with no
// hyphen, and the server reads a code in any letter case.

const CODE_LENGTH = 8;
const GROUP_LENGTH = 4;

const code = defineModel<string>({ required: true });

defineProps<{
    /** What a screen reader calls the group of boxes, such as "Verification code". */
    label: string;
    disabled?: boolean;
}>();

const emit = defineEmits<{
    /** Every box holds a character: the page can send the code. */
    complete: [];
}>();

const characters = ref<string[]>(Array.from({ length: CODE_LENGTH }, () => ''));
const boxes = ref<HTMLInputElement[]>([]);

// A page that empties its model, as after a wrong code, empties the boxes.
watch(code, (heldCode) =>
{
    if (heldCode === '')
    {
        characters.value = Array.from({ length: CODE_LENGTH }, () => '');
    }
});

/** What was typed or pasted, as a code's characters: letters and digits, in capitals, with any hyphen or space removed. */
function codeCharactersIn(text: string): string
{
    return text.replace(/[^a-z0-9]/giu, '').toUpperCase();
}

function focusBox(boxIndex: number): void
{
    const targetIndex = Math.min(Math.max(boxIndex, 0), CODE_LENGTH - 1);

    void nextTick(() =>
    {
        boxes.value[targetIndex]?.focus();
        boxes.value[targetIndex]?.select();
    });
}

/** Writes `typed` into the boxes from `firstBoxIndex` on, one character a box, and tells the page. */
function fillFrom(firstBoxIndex: number, typed: string): void
{
    const filledCharacters = [...characters.value];

    for (let offset = 0; offset < typed.length && firstBoxIndex + offset < CODE_LENGTH; offset += 1)
    {
        filledCharacters[firstBoxIndex + offset] = typed.charAt(offset);
    }

    characters.value = filledCharacters;
    code.value = filledCharacters.join('');
    focusBox(firstBoxIndex + typed.length);

    if (filledCharacters.every((character) => character !== ''))
    {
        emit('complete');
    }
}

/**
 * A box takes one character and moves on to the next. More than one at
 * once is a code filled in by the browser or the phone, which fills the
 * boxes from this one on.
 */
function whenTyped(boxIndex: number, event: Event): void
{
    const box = event.target as HTMLInputElement;
    const typed = codeCharactersIn(box.value);

    if (typed === '')
    {
        const clearedCharacters = [...characters.value];

        clearedCharacters[boxIndex] = '';
        characters.value = clearedCharacters;
        code.value = clearedCharacters.join('');
        box.value = '';

        return;
    }

    fillFrom(boxIndex, typed);
}

/** A pasted code fills every box from the first, with or without its hyphen. */
function whenPasted(event: ClipboardEvent): void
{
    const pasted = codeCharactersIn(event.clipboardData?.getData('text') ?? '');

    if (pasted === '')
    {
        return;
    }

    event.preventDefault();
    fillFrom(0, pasted.slice(0, CODE_LENGTH));
}

function whenKeyPressed(boxIndex: number, event: KeyboardEvent): void
{
    if (event.key === 'Backspace' && characters.value[boxIndex] === '')
    {
        focusBox(boxIndex - 1);
    }
    else if (event.key === 'ArrowLeft')
    {
        focusBox(boxIndex - 1);
    }
    else if (event.key === 'ArrowRight')
    {
        focusBox(boxIndex + 1);
    }
}
</script>

<template>
    <div class="code-input" role="group" :aria-label="label">
        <template v-for="(character, boxIndex) in characters" :key="boxIndex">
            <span v-if="boxIndex === GROUP_LENGTH" class="code-input-gap" aria-hidden="true">-</span>
            <input
                :ref="(box) => { if (box) { boxes[boxIndex] = box as HTMLInputElement; } }"
                class="code-input-box"
                type="text"
                inputmode="text"
                autocapitalize="characters"
                autocomplete="one-time-code"
                spellcheck="false"
                :value="character"
                :disabled="disabled"
                :aria-label="`Character ${boxIndex + 1} of ${CODE_LENGTH}`"
                @input="whenTyped(boxIndex, $event)"
                @paste="whenPasted"
                @keydown="whenKeyPressed(boxIndex, $event)"
            >
        </template>
    </div>
</template>

<style scoped>
.code-input {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    margin-top: 1rem;
}

.code-input-box {
    width: 2.5rem;
    height: 3rem;
    border: 1px solid #CBD5E1;
    border-radius: 0.5rem;
    font: inherit;
    font-size: 1.25rem;
    font-weight: 600;
    text-align: center;
    text-transform: uppercase;
    background: #FFFFFF;
}

.code-input-box:focus {
    border-color: #3B82F6;
    outline: 2px solid #BFDBFE;
}

.code-input-gap {
    padding: 0 0.125rem;
    color: #64748B;
}
</style>
