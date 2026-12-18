import type { Server } from "node:http";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import express from "express";
import type { Logger, PipelineQueue } from "@tbbe/core";

export const ADMIN_BASE_PATH = "/admin/queues";

/** Bull Board on 127.0.0.1 only. The dashboard proxies /admin/queues to it. */
export function startAdminServer(queue: PipelineQueue, port: number, logger: Logger): Server {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(ADMIN_BASE_PATH);
  createBullBoard({ queues: [new BullMQAdapter(queue)], serverAdapter });

  const app = express();
  app.disable("x-powered-by");
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });
  app.use(ADMIN_BASE_PATH, serverAdapter.getRouter());

  const server = app.listen(port, "127.0.0.1", () => {
    logger.info(`Bull Board at http://127.0.0.1:${port}${ADMIN_BASE_PATH}`);
  });
  return server;
}
