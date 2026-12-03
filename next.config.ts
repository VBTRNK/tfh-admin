import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `next dev` would otherwise append a managed block to AGENTS.md, which
  // stays agent-neutral and within its reading budget (ADR-007).
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  poweredByHeader: false,
};

export default nextConfig;
