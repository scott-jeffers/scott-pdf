// The time edits are stamped with. When the engine replays earlier edits to
// rebuild a document, it sets the clock to when each edit was first made, so
// the result is the same as before.

let fixed: number | null = null;

export function now(): Date {
  return new Date(fixed ?? Date.now());
}

export function withClock<T>(time: number, fn: () => T): T {
  const prev = fixed;
  fixed = time;
  try {
    return fn();
  } finally {
    fixed = prev;
  }
}
