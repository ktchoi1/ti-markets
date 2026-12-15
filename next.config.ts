import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // exifr loads Node's fs and zlib at runtime, which fails when bundled.
  serverExternalPackages: ["exifr"],
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
};

export default nextConfig;
