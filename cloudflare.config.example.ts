import { bindings, defineConfig } from "cf/config";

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
		env: {
		},
	},
});
