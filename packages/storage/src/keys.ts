import { validateKey } from './storage';

/** Storage key layout (build plan §3.2). Stage names keep their dots: `script.draft`. */
export const storageKeys = {
  episodePrefix: (episodeId: string) => validateKey(`episodes/${episodeId}`),
  stageRunDir: (episodeId: string, stage: string, runId: string) =>
    validateKey(`episodes/${episodeId}/${stage}/${runId}`),
  stageRunFile: (episodeId: string, stage: string, runId: string, file: string) =>
    validateKey(`episodes/${episodeId}/${stage}/${runId}/${file}`),
  sourceSnapshot: (episodeId: string, sourceId: string) =>
    validateKey(`episodes/${episodeId}/sources/${sourceId}.txt`),
  asset: (episodeId: string, assetId: string, ext: string) =>
    validateKey(`episodes/${episodeId}/assets/${assetId}.${ext}`),
  render: (episodeId: string, file: string) => validateKey(`episodes/${episodeId}/render/${file}`),
};
