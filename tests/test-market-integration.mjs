import assert from "assert";
import path from "path";
import dotenv from "dotenv";
import mongoose from "../backend/node_modules/mongoose/index.js";

dotenv.config({ path: path.resolve("backend/.env") });

import * as geminiService from "../backend/services/geminiService.js";
import * as marketAgentClient from "../backend/services/marketAgentClient.js";
import * as aiResponseManager from "../backend/services/aiResponseManager.js";

async function run() {
    console.log("====================================================");
    console.log("🧪 COFFEE & PEPPER MARKET AGENT INTEGRATION TESTS");
    console.log("====================================================\n");

    const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/bmarket";
    try {
        await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 4000 });
    } catch (_e) {
        console.log("ℹ️ MongoDB offline during unit suite; using catalog fallback.");
    }

    try {
        // 1. Classifier backward compatibility & market intent detection
        assert.strictEqual(aiResponseManager.classifyQuestion("What products are available on B Market?"), "internal");
        assert.strictEqual(aiResponseManager.classifyQuestion("How does coffee cultivation work?"), "external");
        assert.strictEqual(aiResponseManager.classifyQuestion("Does B Market sell coffee, and how is coffee cultivated?"), "hybrid");

        assert.strictEqual(aiResponseManager.classifyMarketIntent("Does B Market sell coffee, and how is coffee cultivated?").needsMarketData, false);
        assert.strictEqual(aiResponseManager.classifyMarketIntent("What is the price of Paderu Pure Black Pepper on B Market?").needsMarketData, false);
        assert.strictEqual(aiResponseManager.classifyMarketIntent("What is the latest black pepper market price and trend?").needsMarketData, true);
        assert.strictEqual(aiResponseManager.classifyMarketIntent("What is today's external coffee market price?").needsMarketData, true);
        assert.strictEqual(aiResponseManager.classifyMarketIntent("Compare B Market black pepper price with external Spices Board market rates").asksComparison, true);
        console.log("1. Market Intent & Backward-Compatible Classifiers -> PASS");

        // 2. Defense-in-depth filtering of hypothetical & unverified rows
        marketAgentClient.resetMarketAgentCacheForTests();
        marketAgentClient.setMarketAgentInvokerForTests(async () => ({
            prices: {
                generated_at: "2026-12-29T08:00:00+00:00",
                last_collected_at: "2026-12-29T06:10:55+00:00",
                currency: "INR",
                unit: "Rs/Kg",
                coffee: [
                    {
                        product: "Coffee (Arabica)",
                        grade: "Demo Reference",
                        price_per_kg: 265,
                        unit: "Rs/Kg",
                        price_date: "2026-12-23",
                        market_location: "Paderu / Araku",
                        source: "Hypothetical Example (Not Actual Market Price)",
                        is_official: false,
                        classification: "Hypothetical Example (Not Actual Market Price)"
                    }
                ],
                pepper: [
                    {
                        product: "Black Pepper",
                        grade: "Garbled",
                        price_per_kg: 699,
                        unit: "Rs/Kg",
                        price_date: "2026-12-24",
                        retrieved_at: "2026-12-29T06:10:55+00:00",
                        market_location: "Cochin, KERALA",
                        source: "Spices Board (IPSTA)",
                        trend: "Rising",
                        is_official: true,
                        classification: "Official Market Reference"
                    },
                    {
                        product: "Black Pepper",
                        grade: "Demo Reference",
                        price_per_kg: 605,
                        unit: "Rs/Kg",
                        price_date: "2026-12-23",
                        market_location: "Araku",
                        source: "Hypothetical Example (Not Actual Market Price)",
                        is_official: false,
                        classification: "Hypothetical Example (Not Actual Market Price)"
                    }
                ],
                spreads: [
                    {
                        market_centre: "Cochin",
                        state: "KERALA",
                        source: "Spices Board (IPSTA)",
                        garbled_date: "2026-12-24",
                        garbled_price: 699,
                        ungarbled_price: 679,
                        spread: 20,
                        pct_diff: 2.95,
                        unit: "Rs/Kg"
                    }
                ],
                coffee_status: {
                    available: false,
                    reason: "No verified external coffee market data collector is currently configured."
                }
            },
            marketData: {
                last_collected_at: "2026-12-29T06:10:55+00:00",
                official_notice: "Spices Board indicative market references.",
                series: [
                    {
                        grade: "Garbled",
                        market_centre: "Cochin",
                        state: "KERALA",
                        source: "Spices Board (IPSTA)",
                        unit: "Rs/Kg",
                        has_data: true,
                        valid_observations: 7,
                        excluded_null_rows: 0,
                        earliest: { price_date: "2026-12-16", avg_price: 692 },
                        previous: { price_date: "2026-12-23", avg_price: 698 },
                        latest: { price_date: "2026-12-24", avg_price: 699, retrieved_at: "2026-12-29T06:10:55+00:00" },
                        latest_abs_diff: 1,
                        latest_pct_diff: 0.14,
                        overall_abs_diff: 7,
                        overall_pct_diff: 1.01,
                        period_mean: 695.5,
                        highest: { price_date: "2026-12-24", avg_price: 699 },
                        lowest: { price_date: "2026-12-16", avg_price: 692 },
                        trend_label: "Rising",
                        reliability_note: "Short-term snapshot: 7 observations.",
                        observations: [{ price_date: "2026-12-24", avg_price: 699 }]
                    }
                ],
                spreads: []
            }
        }));

        const snapshot = await marketAgentClient.fetchVerifiedMarketSnapshot({ forceRefresh: true });
        assert.strictEqual(snapshot.coffeeAvailable, false);
        assert.strictEqual(snapshot.coffeePrices.length, 0, "Hypothetical coffee rows must be stripped");
        assert.strictEqual(snapshot.pepperPrices.length, 1, "Hypothetical pepper rows must be stripped");
        assert.strictEqual(snapshot.pepperPrices[0].pricePerKg, 699);
        console.log("2. Verified-Only Filter & Hypothetical Exclusion -> PASS");

        // 3. Coffee gap honesty + Pepper prompt separation with Gemini mock
        geminiService.setGeminiInvokerForTests(async ({ prompt, systemInstruction }) => {
            assert.ok(!prompt.includes("265"), "Hypothetical coffee price 265 must never reach LLM prompt");
            assert.ok(!prompt.includes("605"), "Hypothetical pepper price 605 must never reach LLM prompt");
            assert.ok(prompt.includes("Spices Board (IPSTA)"), "Official source must be passed");
            assert.ok(prompt.includes("Cochin, KERALA"), "Market location must be passed");
            assert.ok(prompt.includes("2026-12-29T06:10:55+00:00"), "Last collected timestamp must be passed");
            assert.ok(systemInstruction.includes("SEPARATE"), "Separation rule must be enforced");
            return "Verified Spices Board Garbled Pepper in Cochin, KERALA is ₹699.00 Rs/Kg (2026-12-24). Verified external Coffee prices are currently unavailable.";
        });

        const coffeeGapRes = await aiResponseManager.handleAiQuestion({
            question: "What is today's external coffee market price?"
        });
        assert.strictEqual(coffeeGapRes.sources.marketAgent, true);
        assert.strictEqual(coffeeGapRes.marketData.coffeeAvailable, false);
        assert.ok(coffeeGapRes.answer.toLowerCase().includes("unavailable"));
        console.log("3. Coffee Data Gap Honesty -> PASS");

        // 4. Combined Retail (MongoDB/Catalog) vs. External Market comparison
        geminiService.setGeminiInvokerForTests(async ({ prompt }) => {
            assert.ok(prompt.includes("Paderu Pure Black Pepper"), "B Market retail pepper must be included");
            assert.ok(prompt.includes("699.00 Rs/Kg"), "External Spices Board pepper must be included");
            return "B Market Retail: Paderu Pure Black Pepper ₹150/100g. External Market (Spices Board IPSTA, Cochin, KERALA): Garbled ₹699.00 Rs/Kg as of 2026-12-24.";
        });

        const compareRes = await aiResponseManager.handleAiQuestion({
            question: "Compare B Market black pepper price with external Spices Board market rates"
        });
        assert.strictEqual(compareRes.sources.marketAgent, true);
        assert.ok(compareRes.liveData.products.some(p => p.name.includes("Pepper")));
        assert.ok(compareRes.marketData.pepper.length > 0);
        console.log("4. Combined B Market Retail vs. External Market Comparison -> PASS");

        // 5. Graceful fallback when both Market Agent and Gemini are unavailable
        marketAgentClient.setMarketAgentInvokerForTests(async () => {
            throw new Error("Connection refused");
        });
        geminiService.setGeminiInvokerForTests(async () => {
            throw new Error("Gemini unavailable");
        });
        const prevRagUrl = process.env.RAG_SERVICE_URL;
        process.env.RAG_SERVICE_URL = "http://127.0.0.1:8999";

        const offlineRes = await aiResponseManager.handleAiQuestion({
            question: "What is the latest black pepper market price and trend?"
        });
        process.env.RAG_SERVICE_URL = prevRagUrl || "http://127.0.0.1:8001";

        assert.strictEqual(offlineRes.success, true);
        assert.strictEqual(offlineRes.sources.marketAgent, false);
        assert.strictEqual(offlineRes.marketData.available, false);
        assert.ok(offlineRes.answer.toLowerCase().includes("unavailable"));
        console.log("5. Offline Market Agent Graceful Fallback -> PASS");

        console.log("\n🎉 ALL MARKET INTEGRATION UNIT TESTS PASSED!");
    } finally {
        marketAgentClient.setMarketAgentInvokerForTests(null);
        geminiService.setGeminiInvokerForTests(null);
        if (mongoose.connection.readyState === 1) {
            await mongoose.disconnect();
        }
    }
}

run().catch(err => {
    console.error("❌ Market Integration Test Failed:", err);
    process.exit(1);
});
