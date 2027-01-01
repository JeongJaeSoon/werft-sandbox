export const DEFAULT_PORT = 3000;

// Reads the PORT setting. Unset, empty or whitespace-only means the default.
// Otherwise only a plain decimal integer from 1 to 65535 is accepted
// (no sign, fraction, exponent or hex form). Anything else throws.
export function parsePort(value) {
  const text = value?.trim() ?? '';
  if (text === '') return DEFAULT_PORT;
  const port = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${text}": use a decimal integer from 1 to 65535, or leave it unset for ${DEFAULT_PORT}.`);
  }
  return port;
}
