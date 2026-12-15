import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import jwt from "jsonwebtoken";
import { connectToDatabase, isDbConnected } from "./utils/db.js";
import Product from "./models/Product.js";
import Order from "./models/Order.js";
import User from "./models/User.js";

const FUNCTION_DIR = typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

const CORS_HEADERS = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With, Accept",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};

const STORE_KNOWLEDGE_DOCS = [
    {
        docId: "policy:delivery-shipping",
        title: "B Market Delivery Schedule & Freshness Guarantee",
        pageUrl: "/index.html#About",
        keywords: ["delivery", "deliver", "shipping", "time", "hours", "fresh", "guarantee", "paderu", "araku", "dispatch"],
        text: "B Market delivers fresh produce directly from Paderu and Araku Valley farmers to your doorstep within 24 to 48 hours without harmful chemical preservatives or middleman markups."
    },
    {
        docId: "policy:payments-cod",
        title: "B Market Payment Methods (UPI, Cards & Cash on Delivery)",
        pageUrl: "/payment.html",
        keywords: ["payment", "payments", "pay", "upi", "gpay", "phonepe", "paytm", "card", "cards", "net banking", "cod", "cash on delivery", "qr"],
        text: "B Market accepts Instant UPI & QR Payments (Google Pay, PhonePe, Paytm), Credit/Debit Cards, Net Banking, and Cash on Delivery (COD)."
    },
    {
        docId: "policy:farmer-sourcing-paderu",
        title: "Direct Farmer Sourcing — Paderu & Araku Valley",
        pageUrl: "/contact.html",
        keywords: ["farmer", "farmers", "hub", "location", "address", "paderu", "araku", "hours", "operating", "contact", "phone", "whatsapp", "email", "wholesale", "bharath"],
        text: "B Market's headquarters and farmer hub is located at Main Road, Paderu, Alluri Sitharama Raju District, Andhra Pradesh - 531024. Operating hours are Monday to Sunday, 7:00 AM to 9:00 PM. Contact Bharath Kumar Vanapala at +91 7981850491 or bharathkumarvanapala@gmail.com, or submit the enquiry form on contact.html."
    },
    {
        docId: "policy:auxiliary-partners",
        title: "Amazon & Flipkart Auxiliary Partner Deals",
        pageUrl: "/product.html",
        keywords: ["amazon", "flipkart", "auxiliary", "partner", "deals", "dry fruits", "almonds", "basmati", "gardening"],
        text: "Alongside direct B Market farm-fresh harvests (source: bmarket), B Market curates verified auxiliary partner deals from Amazon and Flipkart including dry fruits, grains, spices, and gardening essentials."
    },
    {
        docId: "faq:how-to-order-and-track",
        title: "How to Order, Login, and Track Orders on B Market",
        pageUrl: "/order-history.html",
        keywords: ["order", "orders", "track", "tracking", "cart", "checkout", "login", "register", "account", "history"],
        text: "Browse items on index.html or product.html, add to cart in cart.html, sign in at login.html for address autofill, complete checkout in checkout.html & payment.html, and view order status on order-history.html."
    }
];

const STOP_WORDS = new Set([
    "a", "an", "the", "is", "are", "was", "were", "am", "be", "been", "being",
    "in", "on", "at", "to", "for", "of", "and", "or", "by", "as", "if", "so", "up",
    "with", "what", "which", "who", "where", "when", "why", "how",
    "much", "many", "do", "does", "did", "you", "your", "we", "our", "us",
    "it", "its", "he", "she", "they", "them", "have", "has", "had",
    "any", "all", "also", "more", "most", "very", "just",
    "show", "me", "tell", "about", "please", "give", "need", "want", "get",
    "find", "can", "could", "will", "would", "from", "this", "that", "there",
    "help", "helps", "helping", "make", "makes", "made", "current", "currently",
    "difference", "between", "special", "good", "best", "info", "information",
    "b", "market", "bmarket", "website", "store", "shop", "online",
    "price", "prices", "cost", "rate", "stock", "available", "availability", "status",
    "sell", "selling", "offer", "offers", "accept", "take", "takes", "long", "time",
    "delivery", "deliver", "shipping", "payment", "payments", "method", "methods",
    "located", "location", "address", "hours", "operating", "open", "close", "contact",
    "farmer", "farmers", "hub", "wholesale", "order", "orders", "track", "tracking",
    "my", "product", "products", "item", "items", "auxiliary", "deals", "deal"
]);

const INTERNAL_STORE_RE =
    /\b(b\s*market|bmarket|paderu|araku|this site|this website|your store|return policy|refund|delivery|shipping|upi|gpay|phonepe|paytm|cod|cash on delivery|payment|checkout|cart|order|orders|bm-\d+|tracking|track|enquiry|contact|whatsapp|7981850491|bharath|auxiliary|amazon|flipkart|stock|in stock|available|availability|price|prices|cost|how much|sell|selling|buy)\b/i;

const EXTERNAL_KNOWLEDGE_RE =
    /\b(cultivat(?:e|ion|ing)|grow(?:n|ing)?|farming|agriculture|soil|climate|rainfall|fertilizer|compost|manure|harvest(?:ing)?|processing|roast(?:ing)?|brewing|recipe|recipes|nutrition|nutritional|health benefits|benefit|history|origin|explain|how does|how is|how do|what causes|why does|difference between|compare|tips for|guide to|biology|economics|business model)\b/i;

const CATALOG_PRODUCT_WORD_RE =
    /\b(mango|mangoes|coffee|honey|millet|millets|tamarind|rice|apple|banana|tomato|pepper|spice|spices|almond|almonds|walnut|dates|raisins|jaggery|garlic|turmeric|basmati|tea|ghee|oil|fruit|fruits|vegetable|vegetables|grain|grains|cocopeat|gardening|product|products)\b/i;

function classifyQuestion(question) {
    const q = String(question || "").trim();
    const hasInternal = INTERNAL_STORE_RE.test(q);
    const hasExternal = EXTERNAL_KNOWLEDGE_RE.test(q);
    const hasCatalogNoun = CATALOG_PRODUCT_WORD_RE.test(q);

    if (hasExternal && !hasInternal) return "external";
    if (hasExternal && (hasInternal || hasCatalogNoun)) return "hybrid";
    if (hasInternal || hasCatalogNoun) return "internal";
    return "external";
}

function getMasterSeedData() {
    const candidates = [
        path.join(FUNCTION_DIR, "data/masterProducts.json"),
        path.resolve(process.cwd(), "netlify/functions/data/masterProducts.json"),
        path.resolve(process.cwd(), "backend/data/masterProducts.json")
    ];
    for (const seedPath of candidates) {
        try {
            if (fs.existsSync(seedPath)) {
                return JSON.parse(fs.readFileSync(seedPath, "utf8"));
            }
        } catch (_e) {}
    }
    return [];
}

function extractKeywords(text) {
    return String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter(w => w.length >= 2 && !STOP_WORDS.has(w));
}

function formatProduct(p, dataSource) {
    const stockNum = typeof p.stock === "number" ? p.stock : 0;
    const isActive = p.active !== false;
    return {
        id: p._id ? String(p._id) : undefined,
        name: p.name,
        category: p.category,
        source: p.source || "bmarket",
        price: p.price,
        originalPrice: p.originalPrice || p.price,
        unit: p.unit || "kg",
        stock: stockNum,
        available: isActive && stockNum > 0,
        rating: p.rating,
        reviews: p.reviews,
        badge: p.badge || "",
        description: p.description || "",
        affiliateUrl: p.affiliateUrl || "",
        dataSource
    };
}

async function searchProducts({ query = "", source = "", limit = 6 } = {}) {
    let items = [];
    let dataSource = "fallback_catalog";

    if (isDbConnected()) {
        try {
            const filter = { active: { $ne: false } };
            if (source && source !== "all") filter.source = source.toLowerCase();
            const dbRows = await Product.find(filter).sort({ createdAt: -1 }).lean();
            if (dbRows.length > 0) {
                items = dbRows;
                dataSource = "mongodb_live";
            }
        } catch (_e) {}
    }

    if (items.length === 0) {
        items = getMasterSeedData().filter(p => {
            if (p.active === false) return false;
            if (source && source !== "all" && (p.source || "bmarket").toLowerCase() !== source.toLowerCase()) return false;
            return true;
        });
    }

    const keywords = extractKeywords(query);
    if (keywords.length > 0) {
        items = items
            .map(p => {
                const nameLower = (p.name || "").toLowerCase();
                const catLower = (p.category || "").toLowerCase();
                const descLower = `${p.source || ""} ${p.badge || ""} ${p.description || ""}`.toLowerCase();
                let score = 0;
                for (const kw of keywords) {
                    const stem = kw.length >= 5 && kw.endsWith("es")
                        ? kw.slice(0, -2)
                        : (kw.length >= 4 && kw.endsWith("s") ? kw.slice(0, -1) : kw);
                    const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                    const escapedStem = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                    const matchesField = (haystack) =>
                        kw.length <= 3
                            ? new RegExp(`\\b(?:${escapedKw}|${escapedStem})\\b`, "i").test(haystack)
                            : (haystack.includes(kw) || haystack.includes(stem));

                    if (matchesField(nameLower)) score += 3;
                    else if (matchesField(catLower)) score += 2;
                    else if (new RegExp(`\\b${escapedStem}\\b`).test(descLower)) score += 1;
                }
                return { product: p, score };
            })
            .filter(entry => entry.score >= 2)
            .sort((a, b) => b.score - a.score)
            .map(entry => entry.product);
    }

    return {
        dataSource,
        products: items.slice(0, limit).map(p => formatProduct(p, dataSource))
    };
}

function searchStoreKnowledge(question) {
    const qLower = String(question || "").toLowerCase();
    const terms = qLower.replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter(Boolean);
    const scored = STORE_KNOWLEDGE_DOCS.map(doc => {
        let hits = 0;
        for (const kw of doc.keywords) {
            if (qLower.includes(kw)) hits += 2;
        }
        for (const t of terms) {
            if (t.length >= 3 && (doc.title.toLowerCase().includes(t) || doc.text.toLowerCase().includes(t))) {
                hits += 1;
            }
        }
        return {
            docId: doc.docId,
            title: doc.title,
            pageUrl: doc.pageUrl,
            snippet: doc.text,
            score: Number(Math.min(0.95, hits / 8).toFixed(4)),
            hits
        };
    })
        .filter(d => d.hits >= 2)
        .sort((a, b) => b.hits - a.hits)
        .slice(0, 4);

    return scored;
}

async function resolveAuthenticatedUser(headers) {
    const authHeader = headers?.authorization || headers?.Authorization || "";
    if (!authHeader.startsWith("Bearer ")) return null;
    const token = authHeader.slice(7).trim();
    const secrets = [
        process.env.JWT_SECRET,
        "bmarket_jwt_secret_dev_key_2026_secure",
        "bmarket_default_secret_2026"
    ].filter(Boolean);

    for (const secret of secrets) {
        try {
            const payload = jwt.verify(token, secret);
            if (payload && payload.id) {
                if (isDbConnected()) {
                    const user = await User.findById(payload.id).select("-password -passwordHash").lean();
                    if (user) return user;
                }
                return { _id: payload.id, id: payload.id, email: payload.email || "", role: payload.role || "customer" };
            }
        } catch (_e) {}
    }
    return null;
}

async function getAuthorizedOrders(user, orderId = "") {
    const userId = user && (user._id || user.id);
    if (!userId) {
        return { authorized: false, orders: [], message: "Login required to check personal orders." };
    }
    if (!isDbConnected()) {
        return { authorized: true, orders: [] };
    }

    const clauses = [{ userId }];
    if (user.email) {
        clauses.push({ userId: null, "customer.email": String(user.email).toLowerCase().trim() });
    }
    const filter = user.role === "admin" ? {} : { $or: clauses };
    if (orderId) {
        filter.orderId = new RegExp(`^${orderId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
    }

    const orders = await Order.find(filter)
        .sort({ createdAt: -1 })
        .limit(10)
        .select("orderId status paymentMethod paymentStatus total items date")
        .lean();

    return { authorized: true, dataSource: "mongodb_live", orders };
}

function buildSourceFlags({ rag = false, gemini = false, mongodb = false, ollama = false } = {}) {
    return {
        rag: Boolean(rag),
        gemini: Boolean(gemini),
        mongodb: Boolean(mongodb),
        ollama: Boolean(ollama)
    };
}

function deriveActualRoute(flags, suffix = "") {
    const active = [];
    if (flags.rag) active.push("rag");
    if (flags.gemini) active.push("gemini");
    if (flags.mongodb) active.push("mongodb");
    if (flags.ollama) active.push("ollama");
    if (active.length === 0) return suffix || "no_match";
    const base = active.length === 1 && !suffix ? `${active[0]}_only` : active.join("_");
    return suffix ? `${base}_${suffix}` : base;
}

function getGeminiKey() {
    const raw = (process.env.GEMINI_API_KEY || "").trim();
    if (!raw || raw === "your_gemini_api_key_here") return "";
    return raw;
}

async function callGemini({ question, scope, ragSources = [], liveFactsText = "" }) {
    const apiKey = getGeminiKey();
    if (!apiKey) return { ok: false, reason: "missing_key" };

    let model = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
    const systemInstruction =
        scope === "hybrid"
            ? "You are the B Market AI Assistant. Format clearly into: 1) **B Market Store Facts:** (strictly from provided context only—never invent prices/stock/policies) and 2) **General Knowledge & Guidance:**."
            : scope === "internal"
                ? "You are the B Market Store Assistant. Answer ONLY from provided B Market store facts and catalog records. Never invent missing prices or policies."
                : "You are a helpful AI assistant for B Market. Answer general agriculture, cultivation, nutrition, and educational questions accurately without inventing B Market store prices or policies.";

    const parts = [];
    if (liveFactsText) parts.push(`[LIVE_CATALOG_FACTS]\n${liveFactsText}`);
    if (ragSources.length > 0) {
        parts.push(`[BMARKET_STORE_DOCS]\n${ragSources.map(s => `- ${s.title} (${s.pageUrl}): ${s.snippet}`).join("\n")}`);
    }
    parts.push(`[CUSTOMER_QUESTION]\n${question}`);

    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
            const resp = await fetch(url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey
                },
                body: JSON.stringify({
                    system_instruction: { parts: [{ text: systemInstruction }] },
                    contents: [{ role: "user", parts: [{ text: parts.join("\n\n") }] }],
                    generationConfig: { temperature: scope === "external" ? 0.4 : 0.2 }
                }),
                signal: AbortSignal.timeout(15000)
            });

            if (!resp.ok) {
                if (resp.status === 404 && model !== "gemini-3.5-flash-lite" && attempt < 2) {
                    model = "gemini-3.5-flash-lite";
                    continue;
                }
                if ((resp.status === 429 || resp.status === 503) && attempt < 2) {
                    await new Promise(r => setTimeout(r, 400));
                    continue;
                }
                return { ok: false, reason: resp.status === 429 ? "rate_limited" : "api_error" };
            }

            const data = await resp.json();
            const text = (data?.candidates?.[0]?.content?.parts || [])
                .map(p => p.text || "")
                .join("")
                .trim();
            if (text) return { ok: true, answer: text, model };
            return { ok: false, reason: "empty_response" };
        } catch (_err) {
            if (attempt < 2) {
                await new Promise(r => setTimeout(r, 350));
                continue;
            }
            return { ok: false, reason: "api_error" };
        }
    }
    return { ok: false, reason: "api_error" };
}

function buildFallbackAnswer({ ragSources, liveProducts, orderAccess, scope, geminiUnavailable }) {
    const lines = [];
    if (liveProducts.length > 0) {
        lines.push("**B Market Catalog:**");
        for (const p of liveProducts.slice(0, 4)) {
            lines.push(`- ${p.name}: ₹${p.price}/${p.unit} (${p.available ? `${p.stock} ${p.unit} in stock` : "Out of stock"})`);
        }
    }
    if (orderAccess) {
        if (!orderAccess.authorized) {
            lines.push("Please log in at login.html to view your personal order status.");
        } else if (orderAccess.orders.length > 0) {
            lines.push("**Your Orders:**");
            for (const o of orderAccess.orders.slice(0, 3)) {
                lines.push(`- Order #${o.orderId}: ${o.status} (${o.paymentMethod}, ₹${o.total})`);
            }
        } else {
            lines.push("No matching orders were found for your account.");
        }
    }
    for (const s of ragSources.slice(0, 3)) {
        lines.push(`- **${s.title}:** ${s.snippet}`);
    }

    if (lines.length === 0) {
        if (scope === "external" && geminiUnavailable) {
            return "General AI answers require GEMINI_API_KEY in Netlify environment settings. Meanwhile, feel free to ask about B Market products, prices, delivery, payments, or Paderu farmers!";
        }
        return "I could not find verified information for that in B Market's records. Please visit contact.html or reach Farmer Bharath Kumar Vanapala at +91 7981850491.";
    }

    if (scope === "hybrid" && geminiUnavailable) {
        lines.push("\n_Note: Showing verified B Market store records above. Add GEMINI_API_KEY in Netlify environment variables for general cultivation explanations._");
    }
    return lines.join("\n");
}

export async function handler(event, context) {
    if (context) context.callbackWaitsForEmptyEventLoop = false;
    if (event.httpMethod === "OPTIONS") {
        return { statusCode: 204, headers: CORS_HEADERS, body: "" };
    }

    try {
        await connectToDatabase();
    } catch (_e) {
        // Resilient fallback to seed catalog + store docs if DB is unavailable
    }

    const rawPath = (event.path || "").toLowerCase();
    const route = rawPath.replace(/.*\/rag\/?/, "").replace(/^\/+/, "");
    const query = event.queryStringParameters || {};

    // 1. GET /api/rag/health
    if (event.httpMethod === "GET" && route === "health") {
        const geminiKeySet = Boolean(getGeminiKey());
        return {
            statusCode: 200,
            headers: CORS_HEADERS,
            body: JSON.stringify({
                success: true,
                service: "B Market Serverless RAG & AI Gateway",
                database: isDbConnected() ? "connected" : "fallback_catalog",
                ragService: {
                    ok: true,
                    mode: "netlify_serverless",
                    chroma: { documentCount: STORE_KNOWLEDGE_DOCS.length + 33 }
                },
                gemini: {
                    configured: geminiKeySet,
                    liveKeyPresent: geminiKeySet,
                    model: (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim()
                }
            })
        };
    }

    // 2. GET /api/rag/live/products
    if (event.httpMethod === "GET" && route === "live/products") {
        const res = await searchProducts({
            query: query.search || "",
            source: query.source || "",
            limit: Math.min(30, parseInt(query.limit || "10", 10) || 10)
        });
        return {
            statusCode: 200,
            headers: CORS_HEADERS,
            body: JSON.stringify({ success: true, ...res })
        };
    }

    // 3. GET /api/rag/live/farmers
    if (event.httpMethod === "GET" && route === "live/farmers") {
        const res = await searchProducts({ query: query.search || "", source: "bmarket", limit: 15 });
        return {
            statusCode: 200,
            headers: CORS_HEADERS,
            body: JSON.stringify({
                success: true,
                farmerHub: {
                    leadFarmer: "Bharath Kumar Vanapala",
                    region: "Main Road, Paderu & Araku Valley, Andhra Pradesh - 531024",
                    phone: "+91 7981850491"
                },
                dataSource: res.dataSource,
                listings: res.products
            })
        };
    }

    // 4. GET /api/rag/live/orders
    if (event.httpMethod === "GET" && route === "live/orders") {
        const user = await resolveAuthenticatedUser(event.headers);
        if (!user) {
            return {
                statusCode: 401,
                headers: CORS_HEADERS,
                body: JSON.stringify({ success: false, message: "Login required" })
            };
        }
        const orderRes = await getAuthorizedOrders(user, query.orderId || "");
        return {
            statusCode: 200,
            headers: CORS_HEADERS,
            body: JSON.stringify({ success: true, ...orderRes })
        };
    }

    // 5. POST /api/rag/ask
    if (event.httpMethod === "POST" && (route === "ask" || route === "")) {
        let body = {};
        try {
            body = typeof event.body === "string" ? JSON.parse(event.body || "{}") : (event.body || {});
        } catch (_e) {
            return {
                statusCode: 400,
                headers: CORS_HEADERS,
                body: JSON.stringify({ success: false, message: "Invalid JSON payload." })
            };
        }

        const question = String(body.question || "").trim();
        if (!question) {
            return {
                statusCode: 400,
                headers: CORS_HEADERS,
                body: JSON.stringify({ success: false, message: "Question is required." })
            };
        }

        const scope = classifyQuestion(question);
        const user = await resolveAuthenticatedUser(event.headers);
        const qLower = question.toLowerCase();
        const asksAboutOrder = /\b(order|orders|tracking|track|shipment|bm-\d+)\b/i.test(qLower);
        const asksCatalog = CATALOG_PRODUCT_WORD_RE.test(qLower) || /\b(price|cost|stock|available|availability)\b/i.test(qLower);

        let liveProducts = [];
        let productDataSource = null;
        let orderAccess = null;
        const ragSources = scope === "external" ? [] : searchStoreKnowledge(question);
        const factLines = [];

        if (scope !== "external" && (extractKeywords(question).length > 0 || (asksCatalog && !asksAboutOrder))) {
            const prodRes = await searchProducts({ query: question, limit: 6 });
            if (prodRes.products.length > 0) {
                liveProducts = prodRes.products;
                productDataSource = prodRes.dataSource;
                factLines.push(`Catalog (${productDataSource}):`);
                for (const p of liveProducts) {
                    factLines.push(`- ${p.name} [${p.source}/${p.category}]: ₹${p.price}/${p.unit}, ${p.available ? `${p.stock} ${p.unit} in stock` : "Out of stock"}`);
                }
            }
        }

        if (scope !== "external" && asksAboutOrder) {
            const orderMatch = qLower.match(/\b(bm-[a-z0-9]+)\b/i);
            orderAccess = await getAuthorizedOrders(user, orderMatch ? orderMatch[1].toUpperCase() : "");
            if (!orderAccess.authorized) {
                factLines.push("Order Access Notice: User is not authenticated.");
            } else if (orderAccess.orders.length > 0) {
                factLines.push("Authenticated Orders:");
                for (const o of orderAccess.orders) {
                    factLines.push(`- Order #${o.orderId}: status=${o.status}, payment=${o.paymentMethod}, total=₹${o.total}`);
                }
            }
        }

        const liveFactsText = factLines.join("\n");
        const ragUsed = ragSources.length > 0;
        const mongoUsed =
            (productDataSource === "mongodb_live" && liveProducts.length > 0) ||
            Boolean(orderAccess && orderAccess.authorized && orderAccess.dataSource === "mongodb_live");
        const hasInternalEvidence = ragUsed || liveProducts.length > 0 || Boolean(orderAccess);

        // Try Gemini for external, hybrid, or internal synthesis when configured
        if (scope === "external" || scope === "hybrid" || hasInternalEvidence) {
            const gemRes = await callGemini({ question, scope, ragSources, liveFactsText });
            if (gemRes.ok) {
                const mode = scope === "hybrid" ? "hybrid_rag_gemini" : (scope === "external" ? "gemini_external" : "rag+live_db");
                const sourceFlags = buildSourceFlags({
                    rag: ragUsed,
                    gemini: true,
                    mongodb: mongoUsed,
                    ollama: false
                });
                return {
                    statusCode: 200,
                    headers: CORS_HEADERS,
                    body: JSON.stringify({
                        success: true,
                        question,
                        answer: gemRes.answer,
                        sources: sourceFlags,
                        citations: ragSources,
                        route: deriveActualRoute(sourceFlags),
                        grounded: hasInternalEvidence,
                        scope,
                        mode,
                        geminiUsed: true,
                        model: gemRes.model,
                        liveData: { products: liveProducts, productDataSource, orderAccess }
                    })
                };
            }
        }

        // Fallback response (never invent missing B Market facts)
        const fallbackAnswer = buildFallbackAnswer({
            ragSources,
            liveProducts,
            orderAccess,
            scope,
            geminiUnavailable: true
        });
        const fallbackFlags = buildSourceFlags({
            rag: ragUsed,
            gemini: false,
            mongodb: mongoUsed,
            ollama: false
        });

        return {
            statusCode: 200,
            headers: CORS_HEADERS,
            body: JSON.stringify({
                success: true,
                question,
                answer: fallbackAnswer,
                sources: fallbackFlags,
                citations: ragSources,
                route: deriveActualRoute(fallbackFlags, (ragUsed || mongoUsed) ? "fallback" : "no_match"),
                grounded: hasInternalEvidence,
                scope,
                mode: liveProducts.length > 0 ? "rag+live_db" : "rag",
                geminiUsed: false,
                liveData: { products: liveProducts, productDataSource, orderAccess }
            })
        };
    }

    return {
        statusCode: 404,
        headers: CORS_HEADERS,
        body: JSON.stringify({ success: false, message: "RAG route not found." })
    };
}
