import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ['@tbbe/core', '@tbbe/db', '@tbbe/storage', '@tbbe/providers', '@tbbe/worker'],
  // Node-only libraries stay out of the bundle and load from node_modules at runtime.
  serverExternalPackages: ['pino', 'pino-pretty', 'bullmq', 'ioredis', 'pg', '@prisma/adapter-pg'],
  poweredByHeader: false,
};

export default nextConfig;
