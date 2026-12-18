import type { NextConfig } from "next";

const adminPort = process.env.ADMIN_PORT ?? "3001";

const nextConfig: NextConfig = {
  transpilePackages: ["@tbbe/core", "@tbbe/db", "@tbbe/storage"],
  serverExternalPackages: ["pg", "pino", "bullmq", "ioredis"],
  poweredByHeader: false,
  async rewrites() {
    // Bull Board runs inside the worker; proxy it so it lives at /admin/queues on the dashboard.
    return [
      { source: "/admin/queues", destination: `http://127.0.0.1:${adminPort}/admin/queues` },
      { source: "/admin/queues/:path*", destination: `http://127.0.0.1:${adminPort}/admin/queues/:path*` },
    ];
  },
};

export default nextConfig;
