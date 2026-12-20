export interface CodexProviderConfig {
    baseUrl?: string;
    bearerToken?: string;
    model?: string;
}
/**
 * Extracts active CPRS provider `base_url`, `experimental_bearer_token`, and top-level `model`
 * from a Codex CLI `config.toml` document without executing any provider command.
 */
export declare function parseCodexConfigToml(content: string): CodexProviderConfig;
