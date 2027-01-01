import { randomBytes } from 'node:crypto';
import nodeFs from 'node:fs';
import path from 'node:path';

export const FORMAT_VERSION = 1;

// Permission bits of a `DATA_FILE` that is created by the first save: readable by the owner only.
const NEW_FILE_MODE = 0o600;

// Thrown when saving fails. It is not a BookingError, so the server logs it and answers
// `500 internal error` without the details.
export class StorageError extends Error {}

// Checks a `DATA_FILE` setting once at startup and returns `{ load, save }`.
// `load()` returns `{ bookings, idempotencyKeys }`: the stored bookings and Idempotency-Key records
// (both empty when the file does not exist yet). `idempotencyKeys` is optional in version 1, so a file
// written before it existed loads with no keys. It throws a plain Error when the file cannot be read
// or is not `{ version: 1, bookings: [...] }`.
// `save({ bookings, idempotencyKeys })` writes the whole content synchronously and atomically: the data
// goes to a temporary file in the same directory, is flushed with fsync and is then renamed over the
// real file, so a crash leaves either the old or the new file, never half of one.
// The permission bits of an existing file are kept by every save (the new file gets the same mode
// before the rename); a file created by the first save is `0o600`. Owner and group are not copied.
// Only one server process may use a file at a time: there is no lock.
// A `DATA_FILE` that is a symbolic link is refused at startup, because the atomic save
// replaces the path with a regular file and would silently swap the link for a copy.
// `fs` can be replaced in tests to make a step fail.
export function createFileStorage(file, { fs = nodeFs } = {}) {
  const target = path.resolve(file);
  const directory = path.dirname(target);

  let directoryStat;
  try {
    directoryStat = fs.statSync(directory);
  } catch {
    throw new Error(`DATA_FILE directory does not exist: ${directory}`);
  }
  if (!directoryStat.isDirectory()) {
    throw new Error(`DATA_FILE parent is not a directory: ${directory}`);
  }
  try {
    fs.accessSync(directory, nodeFs.constants.W_OK | nodeFs.constants.X_OK);
  } catch {
    throw new Error(`DATA_FILE directory is not writable: ${directory}`);
  }
  let targetStat = null;
  try {
    // lstat, not stat: a symbolic link is refused (also a broken one) and never followed.
    targetStat = fs.lstatSync(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`cannot read DATA_FILE ${target}: ${error.message}`);
  }
  if (targetStat) {
    if (targetStat.isSymbolicLink()) {
      throw new Error(`DATA_FILE is a symbolic link, use the path of the real file instead: ${target}`);
    }
    if (!targetStat.isFile()) throw new Error(`DATA_FILE is not a regular file: ${target}`);
    try {
      fs.accessSync(target, nodeFs.constants.R_OK | nodeFs.constants.W_OK);
    } catch {
      throw new Error(`DATA_FILE is not readable and writable: ${target}`);
    }
  }

  function load() {
    if (!targetStat) return { bookings: [], idempotencyKeys: [] };
    const text = fs.readFileSync(target, 'utf8');
    if (text.length === 0) {
      throw new Error(`DATA_FILE is empty (0 bytes), treating it as corrupt: ${target}`);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`DATA_FILE is not valid JSON: ${target}`);
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`DATA_FILE must hold an object with "version" and "bookings": ${target}`);
    }
    if (data.version !== FORMAT_VERSION) {
      throw new Error(`DATA_FILE has unsupported version ${JSON.stringify(data.version)} (expected ${FORMAT_VERSION}): ${target}`);
    }
    if (!Array.isArray(data.bookings)) {
      throw new Error(`DATA_FILE "bookings" must be an array: ${target}`);
    }
    if (data.idempotencyKeys !== undefined && !Array.isArray(data.idempotencyKeys)) {
      throw new Error(`DATA_FILE "idempotencyKeys" must be an array when present: ${target}`);
    }
    return { bookings: data.bookings, idempotencyKeys: data.idempotencyKeys ?? [] };
  }

  // Permission bits (`0o777` part only) of the current file, or 0o600 when there is none.
  function existingMode() {
    try {
      return fs.lstatSync(target).mode & 0o777;
    } catch (error) {
      if (error.code === 'ENOENT') return NEW_FILE_MODE;
      throw error;
    }
  }

  function save({ bookings, idempotencyKeys }) {
    const temporary = path.join(
      directory,
      `.${path.basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
    );
    let descriptor;
    try {
      // Keep the permission bits of the file that is about to be replaced, so the rename never
      // loosens (or tightens) them. A file that does not exist yet starts as 0o600: owner only.
      const mode = existingMode();
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      // fchmod, not the open mode: the open mode is reduced by the umask, fchmod is not.
      fs.fchmodSync(descriptor, mode);
      fs.writeFileSync(descriptor, JSON.stringify({ version: FORMAT_VERSION, bookings, idempotencyKeys }));
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, target);
    } catch (error) {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch { /* already failing */ }
      }
      try { fs.rmSync(temporary, { force: true }); } catch { /* nothing more to do */ }
      throw new StorageError(`cannot save bookings to ${target}: ${error.message}`, { cause: error });
    }
    // Make the rename itself durable. Not every platform can fsync a directory, and the data is
    // already in place by now, so a failure here is ignored.
    try {
      const directoryDescriptor = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryDescriptor); } finally { fs.closeSync(directoryDescriptor); }
    } catch { /* best effort */ }
  }

  return { load, save };
}
