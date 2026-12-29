import * as liveDataService from "./liveDataService.js";
import * as ragClient from "./ragClient.js";
import * as geminiService from "./geminiService.js";
import * as marketAgentClient from "./marketAgentClient.js";

const INTERNAL_STORE_RE =
    /\b(b\s*market|bmarket|paderu|araku|this site|this website|your store|return policy|refund|delivery|shipping|upi|gpay|phonepe|paytm|cod|cash on delivery|payment|checkout|cart|order|orders|bm-\d+|tracking|track|enquiry|contact|whatsapp|7981850491|bharath|auxiliary|amazon|flipkart|stock|in stock|available|availability|price|prices|cost|how much|sell|selling|buy)\b/i;

const EXTERNAL_KNOWLEDGE_RE =
    /\b(cultivat(?:e|ion|ing)|grow(?:n|ing)?|farming|agriculture|soil|climate|rainfall|fertilizer|compost|manure|harvest(?:ing)?|processing|roast(?:ing)?|brewing|recipe|recipes|nutrition|nutritional|health benefits|benefit|history|origin|explain|how does|how is|how do|what causes|why does|difference between|compare|tips for|guide to|biology|economics|business model)\b/i;

const CATALOG_PRODUCT_WORD_RE =
    /\b(mango|mangoes|coffee|honey|millet|millets|tamarind|rice|apple|banana|tomato|pepper|spice|spices|almond|almonds|walnut|dates|raisins|jaggery|garlic|turmeric|basmati|tea|ghee|oil|fruit|fruits|vegetable|vegetables|grain|grains|cocopeat|gardening|product|products)\b/i;

const MARKET_COMMODITY_RE =
    /\b(coffee|arabica|robusta|pepper|black pepper|garbled|ungarbled|spices\s*board|ipsta)\b/i;

const MARKET_INTELLIGENCE_RE =
    /\b(market\s*(?:price|prices|rate|rates|trend|trends|history|historical|data|analysis|report|benchmark|update|summary)|spices\s*board|ipsta|cochin|kochi|garbled|ungarbled|spread|historical|history|trend|trends|fluctuat(?:e|ion|ions)|compare|comparison|benchmark|mandi|auction|wholesale\s*(?:price|prices|rate|rates)|external\s*(?:coffee|pepper|market|price|prices|rate|rates)|price\s*(?:change|changes|movement|history|trend)|rising|falling)\b/i;

export function classifyMarketIntent(question) {
    const q = String(question || "").trim();
    const withoutBrand = q.replace(/\bb\s*market\b/gi, " ").replace(/\bbmarket\b/gi, " ");
    const hasCommodity = MARKET_COMMODITY_RE.test(withoutBrand);
    const hasMarketSignal = MARKET_INTELLIGENCE_RE.test(withoutBrand);
    const needsMarketData = hasCommodity && hasMarketSignal;
    const asksCoffee = /\b(coffee|arabica|robusta)\b/i.test(withoutBrand);
    const asksPepper = /\b(pepper|garbled|ungarbled|spices\s*board|ipsta)\b/i.test(withoutBrand);
    const asksComparison =
        /\b(compare|comparison|vs\.?|versus|difference|b\s*market|bmarket|our\s+price|selling\s+price|store\s+price|retail)\b/i.test(q);

    return {
        needsMarketData,
        asksCoffee,
        asksPepper,
        asksComparison
    };
}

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

function mapCitations(matches) {
    return (matches || []).map(m => ({
        title: m.title || m.metadata?.title || "B Market Record",
        pageUrl: m.pageUrl || m.metadata?.pageUrl || "",
        docId: m.docId || m.metadata?.docId || "",
        score: m.score,
        snippet: (m.snippet || m.text || "").slice(0, 240)
    }));
}

function buildSourceFlags({ rag = false, gemini = false, mongodb = false, ollama = false, marketAgent = false } = {}) {
    return {
        rag: Boolean(rag),
        gemini: Boolean(gemini),
        mongodb: Boolean(mongodb),
        ollama: Boolean(ollama),
        marketAgent: Boolean(marketAgent)
    };
}

function deriveActualRoute(flags, suffix = "") {
    const active = [];
    if (flags.rag) active.push("rag");
    if (flags.gemini) active.push("gemini");
    if (flags.mongodb) active.push("mongodb");
    if (flags.ollama) active.push("ollama");
    if (flags.marketAgent) active.push("market_agent");

    if (active.length === 0) {
        return suffix || "no_source";
    }
    const base = active.length === 1 && !suffix ? `${active[0]}_only` : active.join("_");
    return suffix ? `${base}_${suffix}` : base;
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

function formatMarketDataPayload(snapshot) {
    if (!snapshot) return null;
    return {
        available: Boolean(snapshot.available),
        stale: Boolean(snapshot.stale),
        reason: snapshot.reason || null,
        lastUpdated: snapshot.lastCollectedAt || null,
        fetchedAt: snapshot.fetchedAt || null,
        coffeeAvailable: Boolean(snapshot.coffeeAvailable),
        coffeeNotice: snapshot.coffeeNotice || null,
        pepperAvailable: Boolean(snapshot.pepperAvailable),
        coffee: snapshot.coffeePrices || [],
        pepper: (snapshot.pepperSeries || []).map(s => ({
            product: "Black Pepper",
            grade: s.grade,
            pricePerKg: s.latestPrice,
            prevPricePerKg: s.previousPrice,
            latestAbsDiff: s.latestAbsDiff,
            latestPctDiff: s.latestPctDiff,
            overallAbsDiff: s.overallAbsDiff,
            overallPctDiff: s.overallPctDiff,
            periodMean: s.periodMean,
            highestPrice: s.highestPrice,
            highestDate: s.highestDate,
            lowestPrice: s.lowestPrice,
            lowestDate: s.lowestDate,
            unit: s.unit,
            currency: "INR",
            priceDate: s.latestDate,
            lastUpdated: s.retrievedAt || snapshot.lastCollectedAt || null,
            marketLocation: s.marketLocation,
            source: s.source,
            trend: s.trendLabel,
            validObservations: s.validObservations,
            reliabilityNote: s.reliabilityNote
        })),
        spreads: snapshot.spreads || [],
        notice: snapshot.officialNotice || ""
    };
}

function buildMarketFallbackAnswer(snapshot, liveContext, ragMatches, marketIntent) {
    const lines = [];

    if (liveContext?.liveProducts?.length > 0) {
        lines.push("**B Market Retail Selling Prices (Live Store Catalog):**");
        for (const p of liveContext.liveProducts.slice(0, 4)) {
            const stockState = p.available ? `${p.stock} ${p.unit} in stock` : "Out of stock";
            lines.push(`- ${p.name}: ₹${p.price}/${p.unit} (${stockState})`);
        }
    }

    if (!snapshot || !snapshot.available) {
        lines.push(
            `**External Market Intelligence:** Currently unavailable (${snapshot?.reason || "service unreachable"}). ` +
            "Verified external Coffee and Pepper market prices cannot be displayed right now."
        );
    } else {
        if (marketIntent.asksCoffee && !snapshot.coffeeAvailable) {
            lines.push(`**External Coffee Market Prices:** ${snapshot.coffeeNotice}`);
        }
        if (snapshot.pepperSeries.length > 0) {
            lines.push("**Verified External Black Pepper Market Prices (Wholesale Reference — Separate from B Market Retail):**");
            for (const s of snapshot.pepperSeries) {
                const overallPct = s.overallPctDiff !== null ? ` (${s.overallPctDiff >= 0 ? "+" : ""}${s.overallPctDiff}%)` : "";
                lines.push(
                    `- ${s.grade} Pepper | ${s.marketLocation} | Source: ${s.source}: ` +
                    `₹${Number(s.latestPrice).toFixed(2)} ${s.unit} on ${s.latestDate} ` +
                    `| Trend: ${s.trendLabel}${overallPct} | Updated: ${s.retrievedAt || snapshot.lastCollectedAt || "N/A"}`
                );
                if (s.reliabilityNote) {
                    lines.push(`  _${s.reliabilityNote}_`);
                }
            }
        }
        if (snapshot.spreads.length > 0) {
            for (const sp of snapshot.spreads) {
                const loc = [sp.market_centre, sp.state].filter(Boolean).join(", ");
                lines.push(
                    `- Garbled vs Ungarbled Spread (${loc}, ${sp.garbled_date}): ` +
                    `₹${sp.spread >= 0 ? "+" : ""}${sp.spread} ${sp.unit} (${sp.pct_diff ?? "N/A"}%)`
                );
            }
        }
        if (snapshot.stale && snapshot.reason) {
            lines.push(`_${snapshot.reason}_`);
        }
    }

    if (ragMatches?.length > 0) {
        lines.push("**Related B Market Information:**");
        for (const m of ragMatches.slice(0, 2)) {
            const title = m.title || m.metadata?.title || "B Market Document";
            const snippet = (m.snippet || m.text || "").replace(/\s+/g, " ").trim().slice(0, 180);
            lines.push(`- ${title}: ${snippet}...`);
        }
    }

    return lines.join("\n");
}

export async function handleAiQuestion({ question, user = null, legacyKeywordAsk = null }) {
    const scope = classifyQuestion(question);
    const marketIntent = classifyMarketIntent(question);
    const shouldFetchInternal = scope !== "external" || marketIntent.asksComparison;

    // 1. Live MongoDB facts (only when relevant + authorization enforced for orders)
    const liveContextPromise = shouldFetchInternal
        ? liveDataService.retrieveLiveContextForQuestion(question, user)
        : Promise.resolve({ liveProducts: [], productDataSource: null, farmerListings: null, orderResult: null, mongoUsed: false, liveFactsText: "" });

    // 2. Semantic ChromaDB retrieval for internal & hybrid questions
    const ragSearchPromise = (async () => {
        if (!shouldFetchInternal) {
            return { ragMatches: [], ragAvailable: false, ragChunkCount: 0 };
        }
        try {
            const ragHealth = await ragClient.checkRagHealth();
            const ragChunkCount = ragHealth?.chroma?.chunkCount || 0;
            const ragAvailable = Boolean(ragHealth?.ok);
            let ragMatches = [];
            if (ragAvailable && ragChunkCount > 0) {
                const searchRes = await ragClient.searchRagKnowledge(question, 5);
                ragMatches = searchRes?.matches || [];
            }
            return { ragMatches, ragAvailable, ragChunkCount };
        } catch (_err) {
            return { ragMatches: [], ragAvailable: false, ragChunkCount: 0 };
        }
    })();

    // 3. Verified Coffee & Pepper Market Intelligence (server-to-server, verified_only=true)
    const marketPromise = marketIntent.needsMarketData
        ? marketAgentClient.fetchVerifiedMarketSnapshot()
        : Promise.resolve(null);

    const [liveContext, ragState, marketSnapshot] = await Promise.all([
        liveContextPromise,
        ragSearchPromise,
        marketPromise
    ]);

    const { ragMatches, ragAvailable, ragChunkCount } = ragState;
    const citations = mapCitations(ragMatches);
    const liveData = formatLiveDataPayload(liveContext);
    const marketData = formatMarketDataPayload(marketSnapshot);
    const mongoUsed = Boolean(liveContext.mongoUsed);
    const ragUsed = ragMatches.length > 0;
    const marketUsed = Boolean(marketSnapshot && marketSnapshot.available);
    const hasInternalEvidence =
        ragUsed ||
        (liveContext.liveProducts && liveContext.liveProducts.length > 0) ||
        Boolean(liveContext.farmerListings) ||
        Boolean(liveContext.orderResult);

    // =========================================================================
    // ROUTE M: EXTERNAL COFFEE & PEPPER MARKET INTELLIGENCE (+ OPTIONAL STORE)
    // =========================================================================
    if (marketIntent.needsMarketData) {
        const marketFactsText = marketAgentClient.formatMarketFactsText(marketSnapshot);
        const synthesisScope = hasInternalEvidence ? "hybrid" : "market";

        const geminiMarketRes = await geminiService.generateWithGemini({
            question,
            scope: synthesisScope,
            ragContexts: ragMatches,
            liveFactsText: liveContext.liveFactsText,
            marketFactsText
        });

        if (geminiMarketRes.ok) {
            const sourceFlags = buildSourceFlags({
                rag: ragUsed,
                gemini: true,
                mongodb: mongoUsed,
                marketAgent: marketUsed
            });
            return {
                success: true,
                question,
                answer: geminiMarketRes.answer,
                sources: sourceFlags,
                citations,
                route: deriveActualRoute(sourceFlags),
                grounded: marketUsed || ragUsed || mongoUsed,
                scope: synthesisScope,
                mode: hasInternalEvidence ? "hybrid_market_gemini" : "market_gemini",
                geminiUsed: true,
                model: geminiMarketRes.model,
                liveData,
                marketData
            };
        }

        if (ragAvailable && ragChunkCount > 0) {
            try {
                const ragReply = await ragClient.generateRagAnswer(
                    question,
                    liveContext.liveFactsText,
                    5,
                    marketFactsText
                );
                const replyCitations = mapCitations(
                    Array.isArray(ragReply.sources) && ragReply.sources.length > 0
                        ? ragReply.sources
                        : ragMatches
                );
                const ollamaRagUsed = ragUsed || (Array.isArray(ragReply.sources) && ragReply.sources.length > 0);
                const sourceFlags = buildSourceFlags({
                    rag: ollamaRagUsed,
                    mongodb: mongoUsed,
                    ollama: true,
                    marketAgent: marketUsed
                });
                return {
                    success: true,
                    question,
                    answer: ragReply.answer,
                    sources: sourceFlags,
                    citations: replyCitations,
                    route: deriveActualRoute(sourceFlags),
                    grounded: marketUsed || ollamaRagUsed || mongoUsed,
                    scope: synthesisScope,
                    mode: "market_ollama_fallback",
                    geminiUsed: false,
                    fallbackReason: geminiMarketRes.reason,
                    liveData,
                    marketData
                };
            } catch (_ollamaErr) {
                // Fall through to deterministic verified market summary
            }
        }

        const fallbackFlags = buildSourceFlags({
            rag: ragUsed,
            mongodb: mongoUsed,
            marketAgent: marketUsed
        });
        return {
            success: true,
            question,
            answer: buildMarketFallbackAnswer(marketSnapshot, liveContext, ragMatches, marketIntent),
            sources: fallbackFlags,
            citations,
            route: deriveActualRoute(fallbackFlags, marketUsed ? "fallback" : "unavailable"),
            grounded: marketUsed || ragUsed || mongoUsed,
            scope: synthesisScope,
            mode: marketUsed ? "market_verified_fallback" : "market_unavailable_fallback",
            geminiUsed: false,
            fallbackReason: geminiMarketRes.reason,
            liveData,
            marketData
        };
    }

    // =========================================================================
    // ROUTE A: EXTERNAL / GENERAL QUESTIONS -> GEMINI PRIMARY, OLLAMA/RAG FALLBACK
    // =========================================================================
    if (scope === "external") {
        const geminiRes = await geminiService.generateWithGemini({
            question,
            scope: "external"
        });

        if (geminiRes.ok) {
            const sourceFlags = buildSourceFlags({ gemini: true });
            return {
                success: true,
                question,
                answer: geminiRes.answer,
                sources: sourceFlags,
                citations: [],
                route: deriveActualRoute(sourceFlags),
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

        const fallbackRagUsed = fallbackMatches.length > 0;
        const fallbackFlags = buildSourceFlags({ rag: fallbackRagUsed });
        return {
            success: true,
            question,
            answer:
                fallbackRagUsed
                    ? buildRetrievalOnlyAnswer(
                        question,
                        fallbackMatches,
                        liveContext,
                        `External Gemini AI is unavailable (${geminiRes.message}); showing related B Market records only.`
                    )
                    : `General AI responses via Gemini are temporarily unavailable (${geminiRes.message}). Right now I can answer questions about B Market products, live prices & stock, Paderu/Araku sourcing, payments, delivery, and your orders.`,
            sources: fallbackFlags,
            citations: mapCitations(fallbackMatches),
            route: deriveActualRoute(fallbackFlags, fallbackRagUsed ? "fallback" : "gemini_unavailable"),
            grounded: fallbackRagUsed,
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
            const sourceFlags = buildSourceFlags({
                rag: ragUsed,
                gemini: true,
                mongodb: mongoUsed
            });
            return {
                success: true,
                question,
                answer: geminiHybrid.answer,
                sources: sourceFlags,
                citations,
                route: deriveActualRoute(sourceFlags),
                grounded: ragUsed || mongoUsed,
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
                const replyCitations = mapCitations(
                    Array.isArray(ragReply.sources) && ragReply.sources.length > 0
                        ? ragReply.sources
                        : ragMatches
                );
                const ollamaRagUsed = ragUsed || (Array.isArray(ragReply.sources) && ragReply.sources.length > 0);
                const sourceFlags = buildSourceFlags({
                    rag: ollamaRagUsed,
                    mongodb: mongoUsed,
                    ollama: true
                });
                return {
                    success: true,
                    question,
                    answer:
                        `${ragReply.answer}\n\n` +
                        `_Note: External general AI (Gemini) is currently unavailable (${geminiHybrid.message}), so the answer above reflects verified B Market store records and live database data only._`,
                    sources: sourceFlags,
                    citations: replyCitations,
                    route: deriveActualRoute(sourceFlags),
                    grounded: true,
                    scope: "hybrid",
                    mode: "hybrid_rag_ollama_fallback",
                    geminiUsed: false,
                    fallbackReason: geminiHybrid.reason,
                    liveData
                };
            } catch (_ollamaErr) {
                const sourceFlags = buildSourceFlags({
                    rag: ragUsed,
                    mongodb: mongoUsed
                });
                return {
                    success: true,
                    question,
                    answer: buildRetrievalOnlyAnswer(
                        question,
                        ragMatches,
                        liveContext,
                        `Both Gemini and local Ollama are currently unavailable (${geminiHybrid.message}); showing raw retrieved B Market facts.`
                    ),
                    sources: sourceFlags,
                    citations,
                    route: deriveActualRoute(sourceFlags, "retrieval_fallback"),
                    grounded: ragUsed || mongoUsed,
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
        const noMatchFlags = buildSourceFlags();
        return {
            success: true,
            question,
            answer:
                "I could not find verified information for that in B Market's records. " +
                "Please check our Products/Contact pages or reach farmer Bharath Kumar Vanapala at +91 7981850491.",
            sources: noMatchFlags,
            citations: [],
            route: "no_match",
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
            const replyCitations = mapCitations(
                Array.isArray(ragReply.sources) && ragReply.sources.length > 0
                    ? ragReply.sources
                    : ragMatches
            );
            const ollamaRagUsed = ragUsed || (Array.isArray(ragReply.sources) && ragReply.sources.length > 0);
            const sourceFlags = buildSourceFlags({
                rag: ollamaRagUsed,
                mongodb: mongoUsed,
                ollama: true
            });
            return {
                success: true,
                question,
                answer: ragReply.answer,
                sources: sourceFlags,
                citations: replyCitations,
                route: deriveActualRoute(sourceFlags),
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
                const sourceFlags = buildSourceFlags({
                    rag: ragUsed,
                    gemini: true,
                    mongodb: mongoUsed
                });
                return {
                    success: true,
                    question,
                    answer: geminiGrounded.answer,
                    sources: sourceFlags,
                    citations,
                    route: deriveActualRoute(sourceFlags, "fallback"),
                    grounded: true,
                    scope: "internal",
                    mode: "rag+live_db+gemini_fallback",
                    geminiUsed: true,
                    model: geminiGrounded.model,
                    liveData
                };
            }

            const retrievalFlags = buildSourceFlags({
                rag: ragUsed,
                mongodb: mongoUsed
            });
            return {
                success: true,
                question,
                answer: buildRetrievalOnlyAnswer(
                    question,
                    ragMatches,
                    liveContext,
                    "Local answer generation is unavailable right now; showing directly retrieved B Market facts."
                ),
                sources: retrievalFlags,
                citations,
                route: deriveActualRoute(retrievalFlags, "retrieval_fallback"),
                grounded: ragUsed || mongoUsed,
                scope: "internal",
                mode: "retrieval_only_fallback",
                geminiUsed: false,
                liveData
            };
        }
    }

    // Final safety fallback if Python RAG microservice is offline
    const legacySources = typeof legacyKeywordAsk === "function" ? await legacyKeywordAsk(question) : [];
    const fallbackFlags = buildSourceFlags({ mongodb: mongoUsed });
    return {
        success: true,
        question,
        answer: buildRetrievalOnlyAnswer(
            question,
            legacySources,
            liveContext,
            "Vector RAG service is offline; showing live catalog and FAQ records."
        ),
        sources: fallbackFlags,
        citations: mapCitations(legacySources),
        route: deriveActualRoute(fallbackFlags, "legacy_catalog_fallback"),
        grounded: legacySources.length > 0 || Boolean(liveContext.liveProducts.length),
        scope: "internal",
        mode: "legacy_catalog_fallback",
        geminiUsed: false,
        liveData
    };
}
