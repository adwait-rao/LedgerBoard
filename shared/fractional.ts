/**
 * Lexicographic fractional indexing over a URL-safe, ASCII-sorted 62-char alphabet.
 * Generates a string strictly between `a` and `b` (or before `b` / after `a`).
 * Used for column and ticket ordering without renumbering sibling records.
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) {
    throw new Error(`Invalid fractional bounds: "${a}" >= "${b}"`);
  }

  let i = 0;
  while (true) {
    const aChar = i < a.length ? a[i] : DIGITS[0];
    const bChar = b !== null && i < b.length ? b[i] : null;
    const aIdx = DIGITS.indexOf(aChar);
    const bIdx = bChar === null ? BASE : DIGITS.indexOf(bChar);

    if (aIdx === bIdx) {
      i += 1;
      continue;
    }

    if (bIdx - aIdx > 1) {
      const midIdx = Math.floor((aIdx + bIdx) / 2);
      return a.slice(0, i) + DIGITS[midIdx];
    }

    // Adjacent digits: descend into the next position of `a`
    if (b === null || i + 1 < b.length) {
      return a.slice(0, i + 1) + midpoint(a.slice(i + 1), null);
    }
    return a.slice(0, i + 1) + midpoint(a.slice(i + 1), null);
  }
}

export function generateKeyBetween(a: string | null | undefined, b: string | null | undefined): string {
  const left = a && a.length > 0 ? a : null;
  const right = b && b.length > 0 ? b : null;

  if (left === null && right === null) {
    return 'V'; // Middle of alphabet
  }

  if (left === null && right !== null) {
    // Generate a key strictly before `right`
    let i = 0;
    while (i < right.length && right[i] === DIGITS[0]) {
      i += 1;
    }
    if (i === right.length) {
      return right + '0';
    }
    const idx = DIGITS.indexOf(right[i]);
    if (idx > 1) {
      return right.slice(0, i) + DIGITS[Math.floor(idx / 2)];
    }
    if (idx === 1) {
      return right.slice(0, i) + DIGITS[0] + 'V';
    }
    return DIGITS[0] + 'V';
  }

  if (left !== null && right === null) {
    // Generate a key strictly after `left`
    const firstIdx = DIGITS.indexOf(left[0]);
    if (firstIdx < BASE - 2) {
      const step = Math.min(4, Math.ceil((BASE - 1 - firstIdx) / 2));
      return DIGITS[firstIdx + step];
    }
    if (left.length === 1 && firstIdx < BASE - 1) {
      return DIGITS[firstIdx + 1];
    }
    return left + 'V';
  }

  // Both left and right present
  return midpoint(left as string, right as string);
}

export function generateNKeysBetween(
  a: string | null | undefined,
  b: string | null | undefined,
  n: number,
): string[] {
  const result: string[] = [];
  let prev = a ?? null;
  for (let i = 0; i < n; i += 1) {
    const next = generateKeyBetween(prev, b ?? null);
    result.push(next);
    prev = next;
  }
  return result;
}

export function sortByPosition<T extends { position: string; id: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.position < b.position) return -1;
    if (a.position > b.position) return 1;
    return a.id.localeCompare(b.id);
  });
}
