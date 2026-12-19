import { defineConfig } from "cf/config";

// Copy to cloudflare.personal.config.ts (gitignored). Deploy with:
//   cf deploy --mode personal
// Secrets are not declared here. Set them with `cf workers secrets update` (see the README).
export default defineConfig({
	accountId: "<your Cloudflare account ID>",
	worker: {
		name: "dmmmcp",
		compatibilityDate: "2026-07-24",
		entrypoint: "./src/index.ts",
		workersDev: false,
		domains: ["<your.domain.example>"],
		observability: { enabled: true },
		// For OAuth through Cloudflare Access (see the README):
		// env: { ACCESS_TEAM_DOMAIN: bindings.text("<team>.cloudflareaccess.com"), ACCESS_AUD: bindings.text("<aud>") },
	},
});
