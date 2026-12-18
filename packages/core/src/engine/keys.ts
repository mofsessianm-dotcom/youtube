import { canonicalJson, sha256Hex } from '../json';

export function computeInputHash(input: unknown): string {
  return sha256Hex(canonicalJson(input));
}

/**
 * `hash(episodeId, stage, stageVersion, inputHash)`. A succeeded StageRun with the same key is
 * reused instead of running (and paying) again.
 */
export function computeIdempotencyKey(parts: {
  episodeId: string;
  stage: string;
  stageVersion: number;
  inputHash: string;
}): string {
  return sha256Hex(
    canonicalJson([parts.episodeId, parts.stage, parts.stageVersion, parts.inputHash]),
  );
}
