import { createHash } from 'node:crypto';

// Fields of the booking JSON that make up the ETag, in a fixed order. `seriesId` is left out when the
// booking has none, so the ETag never depends on the key order of the object that is passed in.
const ETAG_FIELDS = ['id', 'room', 'title', 'start', 'end', 'status', 'createdAt'];

// The strong ETag of the JSON form of a booking (the object `toJson` makes, or the `booking` of a stored
// Idempotency-Key answer): the first 16 bytes of the SHA-256 of the fixed-order JSON, in base64url,
// in double quotes. Nothing is stored: the same booking gives the same ETag, also after a restart.
export function etagOf(bookingJson) {
  const ordered = {};
  for (const field of ETAG_FIELDS) ordered[field] = bookingJson[field];
  if (bookingJson.seriesId !== undefined) ordered.seriesId = bookingJson.seriesId;
  const digest = createHash('sha256').update(JSON.stringify(ordered), 'utf8').digest();
  return `"${digest.subarray(0, 16).toString('base64url')}"`;
}

// The strong ETag of the calendar file of one booking (GET /bookings/:id.ics): the first 16 bytes of the SHA-256
// of the rendered UTF-8 text, in base64url and double quotes. The text is the body the GET sends, so the ETag
// follows every change that shows in the file (title, room, times, status). It is a hash of other bytes than
// `etagOf`, so the two never match for the same booking. Nothing is stored here either.
export function etagOfIcs(text) {
  const digest = createHash('sha256').update(text, 'utf8').digest();
  return `"${digest.subarray(0, 16).toString('base64url')}"`;
}

// One list item of If-Match: `*`, or an entity-tag (`"..."`, optionally weak as `W/"..."`). The characters
// inside the quotes are RFC 9110 `etagc`: no space, no control character and no double quote.
const ITEM = /\*|(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"/y;
const OWS = /[ \t]*/y;

function skip(pattern, text, position) {
  pattern.lastIndex = position;
  pattern.exec(text);
  return pattern.lastIndex;
}

// Parses the values of the If-Match (or If-None-Match, the same grammar) header lines of one request (`values`
// is every line, in order).
// Repeated lines are one list (RFC 9110), but each line must itself be a valid non-empty list: an empty line,
// an empty list item (`"a", ` or `, "a"`), anything that is not `*` or an entity-tag, and `*` together with
// another item (in one line or across lines) are invalid. Returns `undefined` when there is no line,
// `{ any: true }` for `*`, and `{ tags }` (the items as sent, weak ones included) otherwise. Returns `null` when
// the header is invalid.
export function parseIfMatch(values) {
  if (values.length === 0) return undefined;
  const items = [];
  for (const value of values) {
    let position = skip(OWS, value, 0);
    for (;;) {
      ITEM.lastIndex = position;
      const item = ITEM.exec(value);
      if (!item) return null;
      items.push(item[0]);
      position = skip(OWS, value, ITEM.lastIndex);
      if (position === value.length) break;
      if (value[position] !== ',') return null;
      position = skip(OWS, value, position + 1);
    }
  }
  if (items.includes('*')) return items.length === 1 ? { any: true } : null;
  return { tags: items };
}

// Whether the condition allows the booking whose current ETag is `etag`. `*` matches any booking that
// exists. Otherwise the comparison is strong (RFC 9110): a weak tag (`W/"..."`) never matches.
export function ifMatchAllows(condition, etag) {
  if (condition.any) return true;
  return condition.tags.some((tag) => tag === etag);
}

// Whether the If-None-Match condition matches the booking whose current ETag is `etag` (always strong). `*`
// matches any booking that exists. Otherwise the comparison is weak (RFC 9110): the `W/` prefix is ignored on
// both sides, so `W/"..."` matches the strong ETag with the same value. A match means `304 Not Modified`.
export function ifNoneMatchMatches(condition, etag) {
  if (condition.any) return true;
  const strong = (tag) => tag.replace(/^W\//, '');
  const current = strong(etag);
  return condition.tags.some((tag) => strong(tag) === current);
}
