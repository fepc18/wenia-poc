import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  // Monorepo: el paquete compartido se transpila y el trazado de archivos parte de la raíz.
  transpilePackages: ['@poc/shared'],
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  serverExternalPackages: ['mysql2', 'ioredis'],
  poweredByHeader: false,
};

export default nextConfig;
