import { fail } from './errors.js';
function stripInlineComment(line) {
    let quote = null;
    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (quote === '"') {
            if (ch === '\\') {
                i += 1;
                continue;
            }
            if (ch === '"')
                quote = null;
        }
        else if (quote === "'") {
            if (ch === "'")
                quote = null;
        }
        else if (ch === '"' || ch === "'") {
            quote = ch;
        }
        else if (ch === '#') {
            return line.slice(0, i);
        }
    }
    return line;
}
function parseTomlKeyPart(part) {
    const trimmed = part.trim();
    if (!trimmed)
        fail('Invalid TOML table or key in Codex config.toml.');
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
        try {
            return JSON.parse(trimmed);
        }
        catch {
            fail('Invalid quoted key in Codex config.toml.');
        }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
        return trimmed.slice(1, -1);
    }
    return trimmed;
}
function splitDottedPath(header) {
    const parts = [];
    let current = '';
    let quote = null;
    for (let i = 0; i < header.length; i += 1) {
        const ch = header[i];
        if (quote === '"') {
            current += ch;
            if (ch === '\\' && i + 1 < header.length) {
                i += 1;
                current += header[i];
            }
            else if (ch === '"') {
                quote = null;
            }
        }
        else if (quote === "'") {
            current += ch;
            if (ch === "'")
                quote = null;
        }
        else if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
        }
        else if (ch === '.') {
            parts.push(parseTomlKeyPart(current));
            current = '';
        }
        else {
            current += ch;
        }
    }
    if (quote !== null)
        fail('Unterminated quote in Codex config.toml.');
    parts.push(parseTomlKeyPart(current));
    return parts;
}
function parseStringValue(raw) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('"""') || trimmed.startsWith("'''"))
        return undefined;
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
        try {
            return JSON.parse(trimmed);
        }
        catch {
            return undefined;
        }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
        return trimmed.slice(1, -1);
    }
    return undefined;
}
/**
 * Extracts active CPRS provider `base_url`, `experimental_bearer_token`, and top-level `model`
 * from a Codex CLI `config.toml` document without executing any provider command.
 */
export function parseCodexConfigToml(content) {
    let currentTable = [];
    let topModel;
    let modelProvider;
    const providers = new Map();
    for (const rawLine of content.split(/\r?\n/)) {
        const cleaned = stripInlineComment(rawLine).trim();
        if (!cleaned)
            continue;
        if (cleaned.startsWith('[[') && cleaned.endsWith(']]')) {
            currentTable = ['__array__'];
            continue;
        }
        if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
            currentTable = splitDottedPath(cleaned.slice(1, -1));
            continue;
        }
        const eqIndex = cleaned.indexOf('=');
        if (eqIndex <= 0)
            continue;
        const keyParts = splitDottedPath(cleaned.slice(0, eqIndex));
        const strVal = parseStringValue(cleaned.slice(eqIndex + 1));
        if (strVal === undefined)
            continue;
        const fullPath = [...currentTable, ...keyParts];
        if (fullPath.length === 1) {
            if (fullPath[0] === 'model')
                topModel = strVal;
            else if (fullPath[0] === 'model_provider')
                modelProvider = strVal;
        }
        else if (fullPath.length === 3 && fullPath[0] === 'model_providers') {
            const providerName = fullPath[1];
            const field = fullPath[2];
            const entry = providers.get(providerName) ?? {};
            if (field === 'base_url')
                entry.baseUrl = strVal;
            else if (field === 'experimental_bearer_token')
                entry.bearerToken = strVal;
            providers.set(providerName, entry);
        }
    }
    const selected = modelProvider ? providers.get(modelProvider) : undefined;
    return {
        baseUrl: selected?.baseUrl,
        bearerToken: selected?.bearerToken,
        model: topModel,
    };
}
