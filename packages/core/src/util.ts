/** Runs `fn` over `items` with at most `limit` in flight, keeping result order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function round(value: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function slugify(text: string, maxLength = 60): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}

/** Wraps a JSON payload after instructions, in the form mocks and tests can read back. */
export function withInput(instructions: string, input: unknown): string {
  return `${instructions.trim()}\n\nINPUT (JSON):\n${JSON.stringify(input, null, 2)}`;
}

/** Reads back the payload written by `withInput` (for mocks and tests). */
export function readInput<T = unknown>(prompt: string): T {
  const marker = 'INPUT (JSON):\n';
  const at = prompt.lastIndexOf(marker);
  if (at === -1) throw new Error('prompt has no INPUT (JSON) section');
  return JSON.parse(prompt.slice(at + marker.length)) as T;
}
