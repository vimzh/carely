import type { NextConfig } from "next";

const voiceProxyTarget = process.env.CARELY_VOICE_PROXY_TARGET;

const nextConfig: NextConfig = {
  experimental: {
    serverActions: {
      bodySizeLimit: "45mb",
    },
  },
  rewrites: async () => [
    {
      source: "/pitch",
      destination: "/pitch/index.html",
    },
    ...(voiceProxyTarget ? [{
      source: "/agent/voice",
      destination: new URL("/agent/voice", voiceProxyTarget).href,
    }] : []),
  ],
};

export default nextConfig;
