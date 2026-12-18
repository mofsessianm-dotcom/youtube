import { Queue, type ConnectionOptions } from "bullmq";
import type { ApprovalDecision, ApprovalGate } from "@tbbe/db";

export const QUEUE_NAME = "tbbe-pipeline";

export interface StageJobData {
  kind: "stage";
  episodeId: string;
  stage: string;
  /** Storage key of the stage input JSON. */
  inputRef: string;
  runToken: number;
}

export type ControlAction = "start" | "resume" | "rerun" | "approve";

export interface ControlJobData {
  kind: "control";
  action: ControlAction;
  episodeId: string;
  input?: unknown;
  gate?: ApprovalGate;
  decision?: ApprovalDecision;
  notes?: string;
  payload?: Record<string, unknown>;
}

export type PipelineJobData = StageJobData | ControlJobData;
export type PipelineQueue = Queue<PipelineJobData>;

export function redisConnection(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  const db = url.pathname && url.pathname !== "/" ? Number(url.pathname.slice(1)) : 0;
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number.isFinite(db) ? db : 0,
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
  };
}

export function createPipelineQueue(redisUrl: string): PipelineQueue {
  return new Queue<PipelineJobData>(QUEUE_NAME, { connection: redisConnection(redisUrl) });
}

/** Asks the worker to start, resume, re-run or approve; the web app never runs stage code itself. */
export async function sendControl(queue: PipelineQueue, data: Omit<ControlJobData, "kind">): Promise<void> {
  await queue.add(
    `control.${data.action}`,
    { kind: "control", ...data },
    {
      attempts: 3,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 1000 },
    },
  );
}
