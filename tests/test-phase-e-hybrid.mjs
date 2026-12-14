import assert from "assert";
import path from "path";
import dotenv from "dotenv";
import mongoose from "../backend/node_modules/mongoose/index.js";

dotenv.config({ path: path.resolve("backend/.env") });

import * as geminiService from "../backend/services/geminiService.js";
import * as aiResponseManager from "../backend/services/aiResponseManager.js";

const BASE = "http://127.0.0.1:5001";

async function httpJson(urlPath, { method = "GET", headers = {}, body = null } = {}) {
    const res = await fetch(`${BASE}${urlPath}`, {
        method,
        headers: {
            Accept: "application/json",
            ...(body !== null ? { "Content-Type": "application/json" } : {}),
            ...headers
        },
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

async function run() {
    console.log("====================================================");
    console.log("🧪 PHASE E HYBRID GEMINI + RAG VERIFICATION SUITE");
    console.log("====================================================\n");

    // Ensure Mongoose is connected for in-process aiResponseManager tests (with mocked Gemini scenarios)
    const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/bmarket";
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });

    try {
        // 0. Classifier unit checks
        assert.strictEqual(aiResponseManager.classifyQuestion("What products are available on B Market?"), "internal");
        assert.strictEqual(aiResponseManager.classifyQuestion("What is B Market's return policy?"), "internal");
        assert.strictEqual(aiResponseManager.classifyQuestion("How does coffee cultivation work?"), "external");
        assert.strictEqual(aiResponseManager.classifyQuestion("Does B Market sell coffee, and how is coffee cultivated?"), "hybrid");
        console.log("0. Question Classifier (internal / external / hybrid) -> PASS");

        // Configure test double for Gemini so we deterministically test all Gemini behaviors without hardcoding a secret
        let geminiCalls = 0;
        geminiService.setGeminiInvokerForTests(async ({ scope, prompt }) => {
            geminiCalls++;
            if (scope === "external") {
                return "Coffee cultivation works best in shaded tropical highlands (such as Araku Valley) with well-drained slightly acidic soil (pH 6.0-6.5), moderate rainfall, selective red-cherry harvesting, and sun drying or wet processing.";
            }
            if (scope === "hybrid") {
                assert.ok(prompt.includes("Araku Valley Fresh Filter Coffee Beans"), "Hybrid prompt must include live MongoDB coffee data");
                return (
                    "1) **B Market Store Facts:** Yes! B Market sells **Araku Valley Fresh Filter Coffee Beans** at live price ₹250 per 250g (120 packs in stock).\n" +
                    "2) **General Knowledge & Guidance:** Arabica coffee thrives in shade-grown altitudes between 900m and 1,500m with rich loamy soil and annual pruning."
                );
            }
            return "Grounded response.";
        });

        // Test 1: Gemini General Question
        const t1 = await aiResponseManager.handleAiQuestion({ question: "How does coffee cultivation work?" });
        console.log("1. External Gemini Question -> mode=", t1.mode, "geminiUsed=", t1.geminiUsed);
        assert.strictEqual(t1.scope, "external");
        assert.strictEqual(t1.mode, "gemini_external");
        assert.strictEqual(t1.geminiUsed, true);

        // Test 2 & 6 & 7: B Market Internal Question -> ChromaDB + Live MongoDB (should NOT call Gemini!)
        const beforeInternal = geminiCalls;
        const t2 = await aiResponseManager.handleAiQuestion({ question: "What products are available on B Market?" });
        console.log("2/6/7. Internal B Market Query -> mode=", t2.mode, "liveProducts=", t2.liveData.products.length, "sources=", t2.sources.length, "geminiCallsAdded=", geminiCalls - beforeInternal);
        assert.strictEqual(t2.scope, "internal");
        assert.strictEqual(t2.geminiUsed, false);
        assert.strictEqual(geminiCalls, beforeInternal);
        assert.ok(t2.liveData.products.length > 0);
        assert.strictEqual(t2.liveData.productDataSource, "mongodb_live");

        // Test 3: Hybrid Question -> ChromaDB + Live MongoDB + Gemini
        const t3 = await aiResponseManager.handleAiQuestion({ question: "Does B Market sell coffee, and how is coffee cultivated?" });
        console.log("3. Hybrid Question -> mode=", t3.mode, "geminiUsed=", t3.geminiUsed, "sources=", t3.sources.length, "liveCoffee=", t3.liveData.products.map(p => `${p.name}:₹${p.price}`).join(", "));
        assert.strictEqual(t3.scope, "hybrid");
        assert.strictEqual(t3.mode, "hybrid_rag_gemini");
        assert.strictEqual(t3.geminiUsed, true);
        assert.ok(t3.sources.length > 0);
        assert.ok(t3.liveData.products.some(p => p.name.toLowerCase().includes("coffee")));

        // Test 4 & 5: Gemini API Failure -> Ollama + RAG + Live MongoDB Fallback
        geminiService.setGeminiInvokerForTests(async () => {
            const err = new Error("Internal Server Error from upstream Gemini");
            err.status = 500;
            throw err;
        });
        const t4HybridFallback = await aiResponseManager.handleAiQuestion({ question: "Does B Market sell coffee, and how is coffee cultivated?" });
        console.log("4/5. Gemini 500 Failure -> Fallback mode=", t4HybridFallback.mode, "reason=", t4HybridFallback.fallbackReason, "liveCoffeeCount=", t4HybridFallback.liveData.products.length);
        assert.strictEqual(t4HybridFallback.geminiUsed, false);
        assert.strictEqual(t4HybridFallback.mode, "hybrid_rag_ollama_fallback");
        assert.strictEqual(t4HybridFallback.fallbackReason, "api_error");
        assert.ok(t4HybridFallback.liveData.products.length > 0);

        const t4ExtFallback = await aiResponseManager.handleAiQuestion({ question: "How does black pepper cultivation work?" });
        console.log("4b. External Query on Gemini Failure -> mode=", t4ExtFallback.mode, "reason=", t4ExtFallback.fallbackReason);
        assert.strictEqual(t4ExtFallback.mode, "rag_fallback_gemini_unavailable");

        // Test 9a: Gemini Rate Limit (HTTP 429) with retry -> fallback
        let rateLimitAttempts = 0;
        geminiService.setGeminiInvokerForTests(async () => {
            rateLimitAttempts++;
            const err = new Error("429 RESOURCE_EXHAUSTED");
            err.status = 429;
            throw err;
        });
        const t9RateLimit = await aiResponseManager.handleAiQuestion({ question: "How does organic composting work?" });
        console.log("9a. Gemini 429 Rate Limit -> attempts=", rateLimitAttempts, "mode=", t9RateLimit.mode, "reason=", t9RateLimit.fallbackReason);
        assert.strictEqual(rateLimitAttempts, 2, "Should retry once on 429 before falling back");
        assert.strictEqual(t9RateLimit.fallbackReason, "rate_limited");
        assert.strictEqual(t9RateLimit.geminiUsed, false);

        // Test 9b: Gemini Timeout -> graceful fallback
        const prevTimeout = process.env.GEMINI_TIMEOUT_MS;
        process.env.GEMINI_TIMEOUT_MS = "2000";
        geminiService.setGeminiInvokerForTests(async () => {
            await new Promise(r => setTimeout(r, 2600));
            return "Too late";
        });
        const t9Timeout = await aiResponseManager.handleAiQuestion({ question: "Explain coffee roasting." });
        process.env.GEMINI_TIMEOUT_MS = prevTimeout || "15000";
        console.log("9b. Gemini Timeout -> mode=", t9Timeout.mode, "reason=", t9Timeout.fallbackReason);
        assert.strictEqual(t9Timeout.fallbackReason, "timeout");
        assert.strictEqual(t9Timeout.geminiUsed, false);

        // Reset test double so live Express HTTP checks test actual configured environment
        geminiService.setGeminiInvokerForTests(null);

        // Test 5b: Both Gemini AND local RAG/Ollama unreachable -> retrieval-only/catalog fallback without fabrication
        const prevRagUrl = process.env.RAG_SERVICE_URL;
        process.env.RAG_SERVICE_URL = "http://127.0.0.1:8999";
        const t5BothDown = await aiResponseManager.handleAiQuestion({
            question: "What is the price of Organic Sweet Mangoes?",
            legacyKeywordAsk: async () => [{ title: "Organic Sweet Mangoes (Banganapalli)", text: "Price: ₹160 per kg", score: 1 }]
        });
        process.env.RAG_SERVICE_URL = prevRagUrl || "http://127.0.0.1:8001";
        console.log("5b. Local LLM/RAG Unreachable Fallback -> mode=", t5BothDown.mode, "grounded=", t5BothDown.grounded, "liveProducts=", t5BothDown.liveData.products.length);
        assert.strictEqual(t5BothDown.mode, "legacy_catalog_fallback");
        assert.strictEqual(t5BothDown.grounded, true);
        assert.ok(t5BothDown.answer.includes("₹160"));

        // Test 8 & 10: Live Express HTTP checks on port 5001 (JWT Auth + /api/rag/* + Existing B Market APIs)
        const ragHealth = await httpJson("/api/rag/health");
        console.log("10a. Live GET /api/rag/health ->", ragHealth.status, "geminiConfigured=", ragHealth.data.gemini?.liveKeyPresent, "chromaDocs=", ragHealth.data.ragService?.chroma?.documentCount);
        assert.strictEqual(ragHealth.status, 200);
        assert.ok("gemini" in ragHealth.data);

        const uniq = Date.now().toString().slice(-6);
        const reg = await httpJson("/api/auth/register", {
            method: "POST",
            body: { name: "PhaseE User", email: `phasee_${uniq}@example.com`, mobile: `93${uniq}10`, password: "Password@123" }
        });
        assert.strictEqual(reg.status, 201);
        const token = reg.data.token;

        const orderUnauth = await httpJson("/api/rag/live/orders");
        assert.strictEqual(orderUnauth.status, 401);
        const orderAuth = await httpJson("/api/rag/live/orders", {
            headers: { Authorization: `Bearer ${token}` }
        });
        assert.strictEqual(orderAuth.status, 200);
        assert.strictEqual(orderAuth.data.authorized, true);
        console.log("8. Live JWT Auth & Protected Order Retrieval -> PASS (unauth=401, auth=200)");

        // Live /api/rag/ask without GEMINI_API_KEY configured (real fallback behavior)
        const liveAskHybrid = await httpJson("/api/rag/ask", {
            method: "POST",
            body: { question: "Does B Market sell coffee, and how is coffee cultivated?" }
        });
        console.log("10b. Live POST /api/rag/ask (hybrid without live key) ->", liveAskHybrid.status, "mode=", liveAskHybrid.data.mode, "sources=", liveAskHybrid.data.sources?.length);
        assert.strictEqual(liveAskHybrid.status, 200);

        for (const p of ["/api/health", "/api/products", "/api/enquiry/status"]) {
            const r = await httpJson(p);
            assert.strictEqual(r.status, 200);
        }
        console.log("10c. Existing B Market APIs (/api/health, /api/products, /api/enquiry/status) -> ALL 200 OK");

        console.log("\n🎉 ALL PHASE E TESTS PASSED!");
    } finally {
        await mongoose.disconnect();
    }
}

run().catch(err => {
    console.error("❌ Phase E Test Failed:", err);
    process.exit(1);
});
