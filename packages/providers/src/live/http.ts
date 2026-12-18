import { RetryableError } from '@tbbe/core';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  override name = 'HttpError';
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
  }
}

/**
 * GET with the error mapping every adapter shares: network failures and 429/5xx are
 * retryable, other statuses are not (the classifier reads `status`).
 */
export async function httpGet(
  fetchImpl: FetchLike,
  url: string,
  init: { headers?: Record<string, string>; label: string },
): Promise<{ status: number; text: string; contentType: string }> {
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: init.headers });
  } catch (error) {
    throw new RetryableError(`${init.label}: request failed (${(error as Error).message})`, {
      cause: error,
    });
  }
  const text = await response.text();
  if (!response.ok) {
    throw new HttpError(
      `${init.label}: HTTP ${response.status} ${text.slice(0, 300)}`,
      response.status,
      text,
    );
  }
  return { status: response.status, text, contentType: response.headers.get('content-type') ?? '' };
}
