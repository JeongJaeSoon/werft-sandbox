// ASCII control characters: 0x00-0x1F (including \r, \n and tab) and 0x7F.
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const CONTROL_CHARS_GLOBAL = /[\x00-\x1f\x7f]+/g;

export const hasControlChars = (text) => CONTROL_CHARS.test(text);

// Replaces each run of control characters with one space, so a value can never break
// a mail header or a line of the body. Leading and trailing spaces are removed.
export const stripControlChars = (text) => String(text).replace(CONTROL_CHARS_GLOBAL, ' ').trim();
