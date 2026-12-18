/**
 * Dashboard server: Next.js for the pages and API routes, plus Bull Board at /admin/queues.
 * Binds to WEB_HOST, which the env schema only allows to be a loopback address: there is no
 * dashboard auth yet, so it must never listen on a public interface.
 */
import path from 'node:path';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { loadEnv, loggerFromEnv } from '@tbbe/core';
import { createStageQueueClient } from '@tbbe/worker';
import express from 'express';
import next from 'next';

const env = loadEnv();
const logger = loggerFromEnv(env, 'web');
const dev = process.env.NODE_ENV !== 'production';
const app = next({
  dev,
  dir: path.resolve(import.meta.dirname),
  hostname: env.WEB_HOST,
  port: env.WEB_PORT,
});
const handle = app.getRequestHandler();
await app.prepare();

const queue = createStageQueueClient(env);
queue.on('error', (error) => logger.warn({ error: error.message }, 'queue connection error'));
const board = new ExpressAdapter();
board.setBasePath('/admin/queues');
createBullBoard({
  queues: [new BullMQAdapter(queue)],
  serverAdapter: board,
  options: { uiConfig: { boardTitle: 'TBBE queues' } },
});

const server = express();
server.disable('x-powered-by');
server.use('/admin/queues', board.getRouter() as express.Router);
server.use((req, res) => void handle(req, res));

// Express 5 passes a listen error (port in use, bad host) to this callback.
const httpServer = server.listen(env.WEB_PORT, env.WEB_HOST, (error?: Error) => {
  if (error) {
    logger.fatal({ error: error.message }, `cannot listen on ${env.WEB_HOST}:${env.WEB_PORT}`);
    process.exit(1);
  }
  const address = httpServer.address();
  logger.info({ address, dev }, `dashboard on http://${env.WEB_HOST}:${env.WEB_PORT}/episodes`);
});

async function shutdown() {
  httpServer.close();
  try {
    await queue.close();
    await app.close();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
