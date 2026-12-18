import { describeError, NotImplementedError } from '@tbbe/core';
import { ZodError } from 'zod';

/** JSON body of a POST, or a 400. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new BadRequest('The request body must be JSON.');
  }
}

export class BadRequest extends Error {
  override name = 'BadRequest';
}

/** Runs an action and maps known errors to clear JSON responses. */
export async function action(run: () => Promise<unknown>): Promise<Response> {
  try {
    const result = await run();
    return Response.json({ ok: true, ...(result && typeof result === 'object' ? result : {}) });
  } catch (error) {
    const status =
      error instanceof BadRequest || error instanceof ZodError
        ? 400
        : error instanceof NotImplementedError
          ? 501
          : /not awaiting approval|not on this episode's shortlist|needs notes/.test(String(error))
            ? 409
            : 500;
    return Response.json({ ok: false, error: describeError(error) }, { status });
  }
}
