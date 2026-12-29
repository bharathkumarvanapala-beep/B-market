import { Router } from "express";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import Product from "../models/Product.js";
import { optionalAuth, protect, requireAdmin } from "../middleware/auth.js";
import * as liveDataService from "../services/liveDataService.js";
import * as ragClient from "../services/ragClient.js";
import * as geminiService from "../services/geminiService.js";
import * as aiResponseManager from "../services/aiResponseManager.js";
import * as marketAgentClient from "../services/marketAgentClient.js";

const router = Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const faq = [
    { title: "Delivery", text: "B Market delivers fresh produce directly from local farmers to your doorstep in 24-48 hours." },
    { title: "Payment", text: "We accept UPI (Google Pay, PhonePe, Paytm), Credit/Debit Cards, Net Banking, and Cash on Delivery (COD)." },
    { title: "Freshness Guarantee", text: "Produce is harvested fresh daily without harmful pesticides or chemical preservatives." },
    { title: "Farmer Connection", text: "Farmers receive fair market rates directly without exploitative middleman cuts." }
];

function score(q, text) {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    return terms.reduce((n, w) => n + (text.toLowerCase().includes(w) ? 1 : 0), 0);
}

function getLocalProducts() {
    try {
        const seedPath = path.join(__dirname, "../data/masterProducts.json");
        if (fs.existsSync(seedPath)) {
            return JSON.parse(fs.readFileSync(seedPath, "utf8"));
        }
    } catch (_e) {
        // ignore
    }
    return [];
}

async function legacyKeywordAsk(question) {
    let products = [];
    if (mongoose.connection.readyState === 1) {
        try {
            products = await Product.find({ active: true }).limit(200);
        } catch (_dbErr) {
            products = getLocalProducts();
        }
    } else {
        products = getLocalProducts();
    }

    const docs = [
        ...products.map(p => ({
            title: p.name,
            text: `${p.name}. Category: ${p.category}. ${p.description || ""} Price: ₹${p.price} per ${p.unit || "kg"}. Stock: ${p.stock ?? 100}.`
        })),
        ...faq
    ];

    return docs
        .map(d => ({ ...d, score: score(question, `${d.title} ${d.text}`) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
}

// GET /api/rag/health - Non-sensitive health diagnostics for RAG service, ChromaDB, Ollama, MongoDB & Market Agent
router.get("/health", async (_req, res) => {
    let ragServiceHealth = null;
    let ragError = null;
    try {
        ragServiceHealth = await ragClient.checkRagHealth();
    } catch (err) {
        ragError = err.message;
    }

    const marketAgentHealth = await marketAgentClient.checkMarketAgentHealth();

    res.status(ragServiceHealth ? 200 : 503).json({
        success: Boolean(ragServiceHealth),
        service: "B Market RAG & AI Gateway",
        database: mongoose.connection.readyState === 1 ? "connected" : "fallback_catalog",
        ragService: ragServiceHealth,
        gemini: geminiService.getGeminiStatus(),
        marketAgent: {
            ...marketAgentClient.getMarketAgentConfigStatus(),
            ...marketAgentHealth
        },
        ragError
    });
});

// GET /api/rag/market/prices - Read-only verified external Coffee & Pepper market prices
router.get("/market/prices", async (_req, res) => {
    try {
        const snapshot = await marketAgentClient.fetchVerifiedMarketSnapshot();
        res.status(snapshot.available ? 200 : 503).json({
            success: snapshot.available,
            stale: snapshot.stale,
            lastCollectedAt: snapshot.lastCollectedAt,
            fetchedAt: snapshot.fetchedAt,
            officialNotice: snapshot.officialNotice,
            coffeeAvailable: snapshot.coffeeAvailable,
            coffeeNotice: snapshot.coffeeNotice,
            pepperAvailable: snapshot.pepperAvailable,
            coffee: snapshot.coffeePrices,
            pepper: snapshot.pepperPrices,
            spreads: snapshot.spreads,
            reason: snapshot.reason
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GET /api/rag/live/products - Read-only live MongoDB prices, stock, and availability
router.get("/live/products", async (req, res) => {
    try {
        const { search = "", category = "", source = "", inStock = "false", limit = "10" } = req.query;
        const result = await liveDataService.searchLiveProducts({
            query: String(search),
            category: String(category),
            source: String(source),
            onlyInStock: String(inStock).toLowerCase() === "true",
            limit: Math.min(50, Math.max(1, parseInt(limit, 10) || 10))
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GET /api/rag/live/farmers - Read-only live Paderu/Araku farmer listings
router.get("/live/farmers", async (req, res) => {
    try {
        const { search = "", limit = "15" } = req.query;
        const result = await liveDataService.getFarmerListings({
            query: String(search),
            limit: Math.min(50, Math.max(1, parseInt(limit, 10) || 15))
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GET /api/rag/live/orders - Authenticated customer's own order status from MongoDB
router.get("/live/orders", protect, async (req, res) => {
    try {
        const { orderId = "" } = req.query;
        const result = await liveDataService.getAuthorizedOrders({
            user: req.user,
            orderId: String(orderId)
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GET /api/rag/documents - Admin list of indexed ChromaDB documents
router.get("/documents", requireAdmin, async (_req, res) => {
    try {
        const data = await ragClient.listRagDocuments();
        res.json(data);
    } catch (err) {
        res.status(err.statusCode || 502).json({ success: false, message: err.message });
    }
});

// POST /api/rag/ingest - Admin-protected ingestion of B Market pages, FAQs, approved URLs & static product guides
router.post("/ingest", requireAdmin, async (req, res) => {
    try {
        const body = req.body || {};
        const includePages = body.includePages !== false;
        const includePolicies = body.includePolicies !== false;
        const includeProducts = body.includeProducts !== false;
        const force = Boolean(body.force);
        const documents = Array.isArray(body.documents) ? body.documents : [];
        let safeUrls = [];

        if (body.urls !== undefined) {
            try {
                safeUrls = ragClient.validateApprovedBMarketUrls(body.urls);
            } catch (urlErr) {
                return res.status(403).json({ success: false, message: urlErr.message });
            }
        }

        const staticProducts = includeProducts
            ? await liveDataService.getStaticProductSeedForRag()
            : [];

        const data = await ragClient.ingestRagContent({
            includePages,
            includePolicies,
            staticProducts,
            urls: safeUrls,
            documents,
            force
        });

        res.json(data);
    } catch (err) {
        res.status(err.statusCode || 502).json({ success: false, message: err.message });
    }
});

// PUT /api/rag/documents/:docId - Admin-protected document update
router.put("/documents/:docId", requireAdmin, async (req, res) => {
    try {
        const { title, text, pageUrl, docType, category, force } = req.body || {};
        if (!title || !text) {
            return res.status(400).json({
                success: false,
                message: "Both 'title' and 'text' are required to update a document."
            });
        }

        const data = await ragClient.updateRagDocument(req.params.docId, {
            title: String(title),
            text: String(text),
            pageUrl: String(pageUrl || "/index.html"),
            docType: String(docType || "faq"),
            category: String(category || "general"),
            force: Boolean(force)
        });
        res.json(data);
    } catch (err) {
        res.status(err.statusCode || 502).json({ success: false, message: err.message });
    }
});

// DELETE /api/rag/documents/:docId - Admin-protected document deletion
router.delete("/documents/:docId", requireAdmin, async (req, res) => {
    try {
        const data = await ragClient.deleteRagDocument(req.params.docId);
        res.json(data);
    } catch (err) {
        res.status(err.statusCode || 502).json({ success: false, message: err.message });
    }
});

// POST /api/rag/ask - Intelligent Hybrid Router (Internal RAG + Live MongoDB + External Gemini + Fallbacks)
router.post("/ask", optionalAuth, async (req, res) => {
    try {
        const question = String((req.body && req.body.question) || "").trim();
        if (!question) {
            return res.status(400).json({ success: false, message: "Question is required." });
        }

        const result = await aiResponseManager.handleAiQuestion({
            question,
            user: req.user,
            legacyKeywordAsk
        });
        res.json(result);
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

export default router;
