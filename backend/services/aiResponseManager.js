import * as liveDataService from "./liveDataService.js";
import * as ragClient from "./ragClient.js";
import * as geminiService from "./geminiService.js";

const INTERNAL_STORE_RE =
    /\b(b\s*market|bmarket|paderu|araku|this site|this website|your store|return policy|refund|delivery|shipping|upi|gpay|phonepe|paytm|cod|cash on delivery|payment|checkout|cart|order|orders|bm-\d+|tracking|track|enquiry|contact|whatsapp|7981850491|bharath|auxiliary|amazon|flipkart|stock|in stock|available|availability|price|prices|cost|how much|sell|selling|buy)\b/i;

const EXTERNAL_KNOWLEDGE_RE =
    /\b(cultivat(?:e|ion|ing)|grow(?:n|ing)?|farming|agriculture|soil|climate|rainfall|fertilizer|compost|manure|harvest(?:ing)?|processing|roast(?:ing)?|brewing|recipe|recipes|nutrition|nutritional|health benefits|benefit|history|origin|explain|how does|how is|how do|what causes|why does|difference between|compare|tips for|guide to|biology|economics|business model)\b/i;

const CATALOG_PRODUCT_WORD_RE =
    /\b(mango|mangoes|coffee|honey|millet|millets|tamarind|rice|apple|banana|tomato|pepper|spice|spices|almond|almonds|walnut|dates|raisins|jaggery|garlic|turmeric|basmati|tea|ghee|oil|fruit|fruits|vegetable|vegetables|grain|grains|cocopeat|gardening|product|products)\b/i;

export function classifyQuestion(question) {
    const q = String(question || "").trim();
    const hasInternal = INTERNAL_STORE_RE.test(q);
    const hasExternal = EXTERNAL_KNOWLEDGE_RE.test(q);
    const hasCatalogNoun = CATALOG_PRODUCT_WORD_RE.test(q);

    // Pure external question (e.g., "How does coffee cultivation work?")
    if (hasExternal && !hasInternal) {
        return "external";
    }

    // Hybrid question (e.g., "Does B Market sell coffee, and how is coffee cultivated?")
    if (hasExternal && (hasInternal || hasCatalogNoun)) {
        return "hybrid";
    }

    // Explicit B Market / store / product / order signals
    if (hasInternal || hasCatalogNoun) {
        return "internal";
    }

    // General questions unrelated to B Market go to Gemini external
    return "external";
}

function buildRetrievalOnlyAnswer(question, ragMatches, liveContext, extraNote = "") {
    const lines = [];

    if (liveContext.liveProducts && liveContext.liveProducts.length > 0) {
        lines.push("**Live B Market Catalog (MongoDB):**");
        for (const p of liveContext.liveProducts.slice(0, 4)) {
            const stockState = p.available ? `${p.stock} ${p.unit} in stock` : "Out of stock";
            lines.push(`- ${p.name}: ₹${p.price}/${p.unit} (${stockState})`);
        }
    }

    if (liveContext.orderResult?.authorized && liveContext.orderResult.orders.length > 0) {
        lines.push("**Your Orders:**");
        for (const o of liveContext.orderResult.orders.slice(0, 3)) {
            lines.push(`- Order #${o.orderId}: ${o.status} (${o.paymentMethod}, ₹${o.total})`);
        }
    } else if (liveContext.orderResult && !liveContext.orderResult.authorized) {
        lines.push("Please log in to view your personal order status.");
    }

    if (ragMatches.length > 0) {
        lines.push("**Retrieved B Market Records:**");
        for (const m of ragMatches.slice(0, 3)) {
            const title = m.title || m.metadata?.title || "B Market Document";
            const snippet = (m.snippet || m.text || "").replace(/\s+/g, " ").trim().slice(0, 220);
            lines.push(`- ${title}: ${snippet}...`);
        }
    }

    if (lines.length === 0) {
        return (
            extraNote ||
            "I could not find verified information for that in B Market's records, and AI synthesis is currently unavailable. Please check our Products/Contact pages or reach farmer Bharath Kumar Vanapala at +91 7981850491."
        );
    }

    if (extraNote) {
        lines.push(`\n_${extraNote}_`);
    }
    return lines.join("\n");
}

function mapSources(matches) {
    return (matches || []).map(m => ({
        title: m.title || m.metadata?.title || "B Market Record",
        pageUrl: m.pageUrl || m.metadata?.pageUrl || "",
        docId: m.docId || m.metadata?.docId || "",
        score: m.score,
        snippet: (m.snippet || m.text || "").slice(0, 240)
    }));
}

function formatLiveDataPayload(liveContext) {
    return {
        products: liveContext.liveProducts || [],
        productDataSource: liveContext.productDataSource || null,
        orderAccess: liveContext.orderResult
            ? {
                authorized: liveContext.orderResult.authorized,
                count: liveContext.orderResult.orders.length,
                orders: liveContext.orderResult.orders
            }
            : null
    };
}

export async function handleAiQuestion({ question, user = null, legacyKeywordAsk = null }) {
    const scope = classifyQuestion(question);

    // 1. Live MongoDB facts (only when relevant + authorization enforced for orders)
    const liveContext =
        scope === "external"
            ? { liveProducts: [], productDataSource: null, farmerListings: null, orderResult: null, liveFactsText: "" }
            : await liveDataService.retrieveLiveContextForQuestion(question, user);

    // 2. Semantic ChromaDB retrieval for internal & hybrid questions
    let ragMatches = [];
    let ragAvailable = false;
    let ragChunkCount = 0;

    if (scope !== "external") {
        try {
            const ragHealth = await ragClient.checkRagHealth();
            ragChunkCount = ragHealth?.chroma?.chunkCount || 0;
            ragAvailable = Boolean(ragHealth?.ok);
            if (ragAvailable && ragChunkCount > 0) {
                const searchRes = await ragClient.searchRagKnowledge(question, 5);
                ragMatches = searchRes?.matches || [];
            }
        } catch (_err) {
            ragAvailable = false;
        }
    }

    const sources = mapSources(ragMatches);
    const liveData = formatLiveDataPayload(liveContext);
    const hasInternalEvidence =
        ragMatches.length > 0 ||
        (liveContext.liveProducts && liveContext.liveProducts.length > 0) ||
        Boolean(liveContext.farmerListings) ||
        Boolean(liveContext.orderResult);

    // =========================================================================
    // ROUTE A: EXTERNAL / GENERAL QUESTIONS -> GEMINI PRIMARY, OLLAMA/RAG FALLBACK
    // =========================================================================
    if (scope === "external") {
        const geminiRes = await geminiService.generateWithGemini({
            question,
            scope: "external"
        });

        if (geminiRes.ok) {
            return {
                success: true,
                question,
                answer: geminiRes.answer,
                sources: [],
                grounded: false,
                scope: "external",
                mode: "gemini_external",
                geminiUsed: true,
                model: geminiRes.model,
                liveData
            };
        }

        // Gemini unavailable -> check B Market RAG & fallback cleanly without inventing store facts
        let fallbackMatches = [];
        try {
            const ragHealth = await ragClient.checkRagHealth();
            if ((ragHealth?.chroma?.chunkCount || 0) > 0) {
                const s = await ragClient.searchRagKnowledge(question, 3);
                fallbackMatches = s?.matches || [];
            }
        } catch (_e) {}

        return {
            success: true,
            question,
            answer:
                fallbackMatches.length > 0
                    ? buildRetrievalOnlyAnswer(
                        question,
                        fallbackMatches,
                        liveContext,
                        `External Gemini AI is unavailable (${geminiRes.message}); showing related B Market records only.`
                    )
                    : `General AI responses via Gemini are temporarily unavailable (${geminiRes.message}). Right now I can answer questions about B Market products, live prices & stock, Paderu/Araku sourcing, payments, delivery, and your orders.`,
            sources: mapSources(fallbackMatches),
            grounded: fallbackMatches.length > 0,
            scope: "external",
            mode: "rag_fallback_gemini_unavailable",
            geminiUsed: false,
            fallbackReason: geminiRes.reason,
            liveData
        };
    }

    // =========================================================================
    // ROUTE B: HYBRID QUESTIONS -> RAG + LIVE MONGODB + GEMINI COMBINED
    // =========================================================================
    if (scope === "hybrid") {
        const geminiHybrid = await geminiService.generateWithGemini({
            question,
            scope: "hybrid",
            ragContexts: ragMatches,
            liveFactsText: liveContext.liveFactsText
        });

        if (geminiHybrid.ok) {
            return {
                success: true,
                question,
                answer: geminiHybrid.answer,
                sources,
                grounded: hasInternalEvidence,
                scope: "hybrid",
                mode: "hybrid_rag_gemini",
                geminiUsed: true,
                model: geminiHybrid.model,
                liveData
            };
        }

        // Gemini unavailable -> fallback to Local RAG + Ollama qwen2.5:3b with live DB facts
        if (ragAvailable && ragChunkCount > 0 && hasInternalEvidence) {
            try {
                const ragReply = await ragClient.generateRagAnswer(question, liveContext.liveFactsText, 5);
                return {
                    success: true,
                    question,
                    answer:
                        `${ragReply.answer}\n\n` +
                        `_Note: External general AI (Gemini) is currently unavailable (${geminiHybrid.message}), so the answer above reflects verified B Market store records and live database data only._`,
                    sources: ragReply.sources || sources,
                    grounded: true,
                    scope: "hybrid",
                    mode: "hybrid_rag_ollama_fallback",
                    geminiUsed: false,
                    fallbackReason: geminiHybrid.reason,
                    liveData
                };
            } catch (_ollamaErr) {
                return {
                    success: true,
                    question,
                    answer: buildRetrievalOnlyAnswer(
                        question,
                        ragMatches,
                        liveContext,
                        `Both Gemini and local Ollama are currently unavailable (${geminiHybrid.message}); showing raw retrieved B Market facts.`
                    ),
                    sources,
                    grounded: true,
                    scope: "hybrid",
                    mode: "retrieval_only_fallback",
                    geminiUsed: false,
                    fallbackReason: geminiHybrid.reason,
                    liveData
                };
            }
        }
    }

    // =========================================================================
    // ROUTE C: INTERNAL B MARKET QUESTIONS -> RAG + LIVE MONGODB (OLLAMA PRIMARY)
    // =========================================================================
    if (!hasInternalEvidence && ragAvailable && ragChunkCount > 0) {
        return {
            success: true,
            question,
            answer:
                "I could not find verified information for that in B Market's records. " +
                "Please check our Products/Contact pages or reach farmer Bharath Kumar Vanapala at +91 7981850491.",
            sources: [],
            grounded: false,
            scope: "internal",
            mode: "rag",
            geminiUsed: false,
            liveData
        };
    }

    if (ragAvailable && ragChunkCount > 0) {
        try {
            const ragReply = await ragClient.generateRagAnswer(question, liveContext.liveFactsText, 5);
            return {
                success: true,
                question,
                answer: ragReply.answer,
                sources: ragReply.sources || sources,
                grounded: Boolean(ragReply.grounded),
                scope: "internal",
                mode: liveContext.liveFactsText ? "rag+live_db" : "rag",
                geminiUsed: false,
                liveData
            };
        } catch (_ollamaErr) {
            // Local Ollama down -> try Gemini strictly grounded in B Market context, else retrieval-only
            const geminiGrounded = await geminiService.generateWithGemini({
                question,
                scope: "internal",
                ragContexts: ragMatches,
                liveFactsText: liveContext.liveFactsText
            });

            if (geminiGrounded.ok) {
                return {
                    success: true,
                    question,
                    answer: geminiGrounded.answer,
                    sources,
                    grounded: true,
                    scope: "internal",
                    mode: "rag+live_db+gemini_fallback",
                    geminiUsed: true,
                    model: geminiGrounded.model,
                    liveData
                };
            }

            return {
                success: true,
                question,
                answer: buildRetrievalOnlyAnswer(
                    question,
                    ragMatches,
                    liveContext,
                    "Local answer generation is unavailable right now; showing directly retrieved B Market facts."
                ),
                sources,
                grounded: true,
                scope: "internal",
                mode: "retrieval_only_fallback",
                geminiUsed: false,
                liveData
            };
        }
    }

    // Final safety fallback if Python RAG microservice is offline
    const legacySources = typeof legacyKeywordAsk === "function" ? await legacyKeywordAsk(question) : [];
    return {
        success: true,
        question,
        answer: buildRetrievalOnlyAnswer(
            question,
            legacySources,
            liveContext,
            "Vector RAG service is offline; showing live catalog and FAQ records."
        ),
        sources: legacySources,
        grounded: legacySources.length > 0 || Boolean(liveContext.liveProducts.length),
        scope: "internal",
        mode: "legacy_catalog_fallback",
        geminiUsed: false,
        liveData
    };
}
