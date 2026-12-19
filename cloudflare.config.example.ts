import { bindings, defineConfig } from "cf/config";

// Copy to cloudflare.personal.config.ts (gitignored). Deploy with:
//   cf deploy --mode personal --secrets-file .env.secrets
// .env.secrets (gitignored): MCP_TOKEN, DMM_API_KEY and the debrid keys you want (TB_KEY, RD_KEY, AD_KEY).
export default defineConfig({
	accountId: "<your Cloudflare account ID>",
	worker: {
		name: "dmm-mcp-proxy",
		compatibilityDate: "2026-07-24",
		entrypoint: "./src/index.ts",
		workersDev: false,
		domains: ["<your.domain.example>"],
		observability: { enabled: true },
		env: {
			// BLOCKED_TOOLS: bindings.text("delete_torrent"), // optional deny list
			MCP_TOKEN: bindings.secret(),
			DMM_API_KEY: bindings.secret(),
			TB_KEY: bindings.secret(),
			// RD_KEY: bindings.secret(),
			// AD_KEY: bindings.secret(),
		},
	},
});
