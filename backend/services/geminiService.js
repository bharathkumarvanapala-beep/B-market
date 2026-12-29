import { GoogleGenAI } from "@google/genai";

let customInvokerForTests = null;

export function setGeminiInvokerForTests(fn) {
    customInvokerForTests = typeof fn === "function" ? fn : null;
}

function getApiKey() {
    const raw = (process.env.GEMINI_API_KEY || "").trim();
    if (!raw || raw === "your_gemini_api_key_here") return "";
    return raw;
}

export function getGeminiStatus() {
    const key = getApiKey();
    return {
        configured: Boolean(key || customInvokerForTests),
        liveKeyPresent: Boolean(key),
        model: (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim(),
        timeoutMs: Math.max(2000, parseInt(process.env.GEMINI_TIMEOUT_MS || "15000", 10) || 15000),
        searchGroundingEnabled: String(process.env.GEMINI_ENABLE_SEARCH_GROUNDING || "false").toLowerCase() === "true"
    };
}

function buildSystemInstruction(scope, { hasMarketFacts = false } = {}) {
    const marketRules = hasMarketFacts
        ? (
            "\n\nMARKET INTELLIGENCE RULES (MANDATORY):\n" +
            "- Keep B Market retail selling prices (e.g., pack weights like 100g/250g from [LIVE_DATABASE_FACTS]), " +
            "external wholesale market prices (Rs/Kg from [EXTERNAL_MARKET_INTELLIGENCE]), and farmer procurement prices strictly SEPARATE.\n" +
            "- For every external market price shown, always cite its exact source, market location, unit (Rs/Kg), price date, and last-collected timestamp.\n" +
            "- Never invent external Coffee or Pepper prices. If [EXTERNAL_MARKET_INTELLIGENCE] states Coffee or Pepper market data is UNAVAILABLE, state that clearly.\n" +
            "- Never present hypothetical/demo prices or make buy/sell recommendations or price forecasts; include the reliability note for short historical windows."
        )
        : "";

    if (scope === "hybrid") {
        return (
            "You are the B Market AI Assistant. The user's question requires BOTH internal B Market store facts " +
            "and external/market/general knowledge. Format your response clearly into labeled sections:\n" +
            "1) **B Market Store Facts:** Answer ONLY using the provided [LIVE_DATABASE_FACTS] and [INTERNAL_RAG_SOURCES]. " +
            "Do NOT invent prices, stock counts, delivery rules, or policies that are not explicitly given.\n" +
            "2) **External Market & General Knowledge:** Use [EXTERNAL_MARKET_INTELLIGENCE] (if provided) and accurate general guidance." +
            marketRules
        );
    }

    if (scope === "market") {
        return (
            "You are the B Market & Commodity Market Intelligence Assistant. " +
            "Answer strictly using the provided [EXTERNAL_MARKET_INTELLIGENCE], [LIVE_DATABASE_FACTS], and [INTERNAL_RAG_SOURCES]. " +
            "Do NOT invent prices, market centres, dates, or forecasts." +
            marketRules
        );
    }

    if (scope === "internal") {
        return (
            "You are the B Market Store Assistant. Answer strictly from the provided [LIVE_DATABASE_FACTS] and " +
            "[INTERNAL_RAG_SOURCES]. Never invent B Market product prices, stock levels, return policies, or order details. " +
            "If the provided context does not contain a detail, state clearly that it is not found in B Market records." +
            marketRules
        );
    }

    return (
        "You are a helpful AI assistant integrated into B Market (an organic farm-fresh & auxiliary marketplace from Paderu & Araku Valley). " +
        "Answer general agriculture, coffee/pepper cultivation, nutrition, business, and educational questions clearly and concisely. " +
        "Do NOT claim or invent B Market store prices, stock counts, order statuses, or internal store policies." +
        marketRules
    );
}

function buildPrompt({ question, scope, ragContexts = [], liveFactsText = "", marketFactsText = "" }) {
    const sections = [];

    if (liveFactsText && liveFactsText.trim()) {
        sections.push(`[LIVE_DATABASE_FACTS]\n${liveFactsText.trim()}`);
    }

    if (marketFactsText && marketFactsText.trim()) {
        sections.push(marketFactsText.trim());
    }

    if (Array.isArray(ragContexts) && ragContexts.length > 0) {
        const ragText = ragContexts
            .map((ctx, i) => {
                const title = ctx.title || ctx.metadata?.title || `Source ${i + 1}`;
                const pageUrl = ctx.pageUrl || ctx.metadata?.pageUrl || "";
                const body = ctx.snippet || ctx.text || "";
                return `[${i + 1}] ${title} (${pageUrl}):\n${body}`;
            })
            .join("\n\n");
        sections.push(`[INTERNAL_RAG_SOURCES]\n${ragText}`);
    }

    if (sections.length === 0 && scope !== "external") {
        sections.push("[INTERNAL_RAG_SOURCES]\nNo verified B Market internal records matched this query.");
    }

    sections.push(`[CUSTOMER_QUESTION]\n${question}`);
    return sections.join("\n\n---\n\n");
}

function normalizeGeminiError(err) {
    const status = err?.status || err?.code || err?.response?.status || null;
    const msg = String(err?.message || "Gemini request failed");
    const lower = msg.toLowerCase();

    if (err?.name === "TimeoutError" || err?.name === "AbortError" || lower.includes("timed out") || lower.includes("timeout")) {
        return { reason: "timeout", retryable: true, statusCode: 504, message: "Gemini request timed out." };
    }
    if (status === 429 || lower.includes("429") || lower.includes("resource_exhausted") || lower.includes("rate limit") || lower.includes("quota")) {
        return { reason: "rate_limited", retryable: true, statusCode: 429, message: "Gemini rate limit or quota reached." };
    }
    if (status === 503 || lower.includes("503") || lower.includes("unavailable") || lower.includes("high demand")) {
        return { reason: "service_unavailable", retryable: true, statusCode: 503, message: "Gemini service is temporarily busy (503)." };
    }
    if (status === 401 || status === 403 || lower.includes("api_key_invalid") || lower.includes("permission")) {
        return { reason: "auth_error", retryable: false, statusCode: 401, message: "Gemini API authentication failed." };
    }
    return { reason: "api_error", retryable: false, statusCode: status || 502, message: "Gemini service temporarily unavailable." };
}

async function callWithTimeout(promiseFn, timeoutMs) {
    let timerId;
    const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => {
            const err = new Error(`Gemini request timed out after ${timeoutMs}ms`);
            err.name = "TimeoutError";
            reject(err);
        }, timeoutMs);
    });

    try {
        return await Promise.race([promiseFn(), timeoutPromise]);
    } finally {
        clearTimeout(timerId);
    }
}

export async function generateWithGemini({
    question,
    scope = "external",
    ragContexts = [],
    liveFactsText = "",
    marketFactsText = ""
}) {
    const statusInfo = getGeminiStatus();
    const apiKey = getApiKey();

    if (!apiKey && !customInvokerForTests) {
        return {
            ok: false,
            reason: "missing_key",
            message: "GEMINI_API_KEY is not configured in backend environment variables."
        };
    }

    const hasMarketFacts = Boolean(marketFactsText && marketFactsText.trim());
    const systemInstruction = buildSystemInstruction(scope, { hasMarketFacts });
    const prompt = buildPrompt({ question, scope, ragContexts, liveFactsText, marketFactsText });
    let activeModel = statusInfo.model;
    const timeoutMs = statusInfo.timeoutMs;
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const text = await callWithTimeout(async () => {
                if (customInvokerForTests) {
                    const out = await customInvokerForTests({ model: activeModel, systemInstruction, prompt, scope });
                    return typeof out === "string" ? out : String(out?.text || "");
                }

                const ai = new GoogleGenAI({ apiKey });
                const config = {
                    systemInstruction,
                    temperature: scope === "external" ? 0.4 : 0.2
                };
                if (statusInfo.searchGroundingEnabled && (scope === "external" || scope === "hybrid")) {
                    config.tools = [{ googleSearch: {} }];
                }

                const response = await ai.models.generateContent({
                    model: activeModel,
                    contents: prompt,
                    config
                });
                return (response && response.text ? response.text : "").trim();
            }, timeoutMs);

            if (!text) {
                return { ok: false, reason: "empty_response", message: "Gemini returned an empty response." };
            }

            return {
                ok: true,
                answer: text,
                model: activeModel,
                scope
            };
        } catch (err) {
            const normalized = normalizeGeminiError(err);
            // If configured model returned 404 (deprecated), retry once with gemini-3.5-flash-lite
            if (normalized.statusCode === 404 && activeModel !== "gemini-3.5-flash-lite" && attempt < maxAttempts) {
                activeModel = "gemini-3.5-flash-lite";
                continue;
            }
            // Retry once on transient rate-limit or 503 high-demand spikes before falling back
            if (normalized.retryable && attempt < maxAttempts) {
                await new Promise(r => setTimeout(r, 450));
                continue;
            }
            return {
                ok: false,
                reason: normalized.reason,
                statusCode: normalized.statusCode,
                message: normalized.message
            };
        }
    }

    return { ok: false, reason: "api_error", message: "Gemini request failed after retries." };
}
