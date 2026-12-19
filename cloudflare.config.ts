import { bindings, defineConfig, type CloudflareConfig } from "cf/config";

/**
 * Generic template. Your deployment lives in the gitignored
 * cloudflare.personal.config.ts:  cf deploy --mode personal --secrets-file .env.secrets
 */
const template: CloudflareConfig = {
	worker: {
		name: "dmm-mcp-proxy",
		compatibilityDate: "2026-07-24",
		entrypoint: "./src/index.ts",
		workersDev: true,
		observability: { enabled: true },
		env: {
			MCP_TOKEN: bindings.secret(),
			DMM_API_KEY: bindings.secret(),
		},
	},
};

export default defineConfig(async (ctx): Promise<CloudflareConfig> => {
	if (ctx.mode === undefined) return template;
	if (!/^[a-z0-9-]+$/.test(ctx.mode)) throw new Error(`Invalid mode "${ctx.mode}"`);
	const loaded = await import(`./cloudflare.${ctx.mode}.config.ts`);
	const config = loaded.default;
	return typeof config === "function" ? await config(ctx) : config;
});
