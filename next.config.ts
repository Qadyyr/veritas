import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Standard build on serverless hosts; standalone output is for self-hosting.
  ...(process.env.VERCEL ? {} : { output: "standalone" as const }),
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // Ship the reference corpus and runtime-native packages with API routes.
  outputFileTracingIncludes: {
    "/api/**": [
      "./db/corpus.json",
      "./node_modules/.prisma/client/**",
      "./node_modules/libsql/**",
    ],
  },
  serverExternalPackages: ["@prisma/client", "@libsql/client", "libsql", "z-ai-web-dev-sdk"],
};

export default nextConfig;
