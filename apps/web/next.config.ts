import type { NextConfig } from "next"

const config: NextConfig = {
	// One static page: `next build` writes plain files to out/, with no server.
	output: "export",
	images: { unoptimized: true },
	// `bun run typecheck` checks the types with the repo's TypeScript.
	typescript: { ignoreBuildErrors: true },
	poweredByHeader: false,
	// Stop `next dev` from writing an AGENTS.md of its own into this folder.
	agentRules: false,
	experimental: { agentUpgrade: false },
}

export default config
