import type { NextConfig } from 'next';
import { existsSync } from 'node:fs';

const config: NextConfig = {
  serverExternalPackages: ['@electric-sql/pglite'],
  // Drop your QR image at public/upi-qr.png and rebuild; the booking page picks it up.
  env: { HAS_UPI_QR: existsSync('public/upi-qr.png') ? '1' : '' },
  // The landing page stays a plain static file.
  async rewrites() {
    return [{ source: '/', destination: '/index.html' }];
  },
};
export default config;
