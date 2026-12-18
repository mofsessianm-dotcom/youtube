/**
 * Setup file for the unit and integration suites: tests never call paid or rate-limited APIs,
 * so any fetch to a host other than this machine fails loudly instead of going out.
 */
const realFetch = globalThis.fetch;
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(href).hostname;
  if (LOCAL.has(host)) return realFetch(input, init);
  return Promise.reject(
    new Error(`Tests may not call external hosts (tried ${new URL(href).origin})`),
  );
}) as typeof fetch;
