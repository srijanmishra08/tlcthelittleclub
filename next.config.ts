import type { NextConfig } from 'next';

const config: NextConfig = {
  serverExternalPackages: ['@electric-sql/pglite'],
  // The landing page stays a plain static file.
  async rewrites() {
    return [{ source: '/', destination: '/index.html' }];
  },
};
export default config;
