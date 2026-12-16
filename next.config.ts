import type { NextConfig } from 'next';
import path from 'node:path';

const config: NextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: path.resolve(import.meta.dirname),
  typedRoutes: true,
  images: {
    remotePatterns: [],
  },
  redirects: async () => ['/', '/:path((?!api/|_next/).+)'].map(source => ({
    source,
    has: [{ type: 'host' as const, value: 'upexbunkai.vercel.app' }],
    destination: `https://bunkai.upexgalaxy.com${source === '/' ? '/' : '/:path'}`,
    // Temporary (307) until the new domain has proven itself; /api stays put because a cross-host redirect drops Authorization.
    permanent: false,
  })),
};

export default config;
