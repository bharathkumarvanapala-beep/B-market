import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import Product from "../models/Product.js";
import Order from "../models/Order.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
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

function isDbConnected() {
    return mongoose.connection.readyState === 1;
}

function getMasterSeedData() {
    try {
        const seedPath = path.join(__dirname, "../data/masterProducts.json");
        if (fs.existsSync(seedPath)) {
            return JSON.parse(fs.readFileSync(seedPath, "utf8"));
        }
    } catch (e) {
        console.warn("liveDataService seed read notice:", e.message);
    }
    return [];
}

function formatLiveProduct(p, dataSource) {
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

function extractKeywords(text) {
    return String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter(w => w.length >= 2 && !STOP_WORDS.has(w));
}

export async function searchLiveProducts({ query = "", category = "", source = "", onlyInStock = false, limit = 10 } = {}) {
    let items = [];
    let dataSource = "fallback_catalog";

    if (isDbConnected()) {
        try {
            const filter = { active: { $ne: false } };
            if (category && category !== "all") filter.category = category.toLowerCase();
            if (source && source !== "all") filter.source = source.toLowerCase();
            if (onlyInStock) filter.stock = { $gt: 0 };

            const dbRows = await Product.find(filter).sort({ createdAt: -1 }).lean();
            if (dbRows.length > 0) {
                items = dbRows;
                dataSource = "mongodb_live";
            }
        } catch (err) {
            console.warn("Live MongoDB product query failed, using fallback:", err.message);
        }
    }

    if (items.length === 0) {
        items = getMasterSeedData().filter(p => {
            if (p.active === false) return false;
            if (category && category !== "all" && (p.category || "").toLowerCase() !== category.toLowerCase()) return false;
            if (source && source !== "all" && (p.source || "bmarket").toLowerCase() !== source.toLowerCase()) return false;
            if (onlyInStock && (typeof p.stock === "number" ? p.stock : 0) <= 0) return false;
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
        products: items.slice(0, limit).map(p => formatLiveProduct(p, dataSource))
    };
}

export async function getFarmerListings({ query = "", limit = 15 } = {}) {
    const result = await searchLiveProducts({
        query,
        source: "bmarket",
        limit
    });

    return {
        farmerHub: {
            leadFarmer: "Bharath Kumar Vanapala",
            region: "Main Road, Paderu & Araku Valley, Alluri Sitharama Raju District, Andhra Pradesh - 531024",
            hours: "Monday - Sunday, 7:00 AM - 9:00 PM",
            phone: "+91 7981850491"
        },
        dataSource: result.dataSource,
        listings: result.products
    };
}

export async function getAuthorizedOrders({ user, orderId = "" } = {}) {
    const userId = user && (user._id || user.id);
    if (!userId) {
        return {
            authorized: false,
            message: "Authentication required. Please log in to check order status or order history.",
            orders: []
        };
    }

    if (!isDbConnected()) {
        return {
            authorized: true,
            dataSource: "database_offline",
            orders: []
        };
    }

    const cleanOrderId = String(orderId || "").trim();
    const isAdmin = user.role === "admin";
    const ownerClauses = [];

    if (!isAdmin) {
        if (mongoose.Types.ObjectId.isValid(String(userId))) {
            ownerClauses.push({ userId });
        }
        if (user.email) {
            ownerClauses.push({ userId: null, "customer.email": String(user.email).toLowerCase().trim() });
        }
        if (ownerClauses.length === 0) {
            return { authorized: true, dataSource: "mongodb_live", orders: [] };
        }
    }

    const queryFilter = isAdmin ? {} : { $or: ownerClauses };
    if (cleanOrderId) {
        queryFilter.orderId = new RegExp(`^${cleanOrderId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
    }

    const orders = await Order.find(queryFilter)
        .sort({ createdAt: -1 })
        .limit(10)
        .select("orderId orderNumber status paymentMethod paymentStatus total items date createdAt")
        .lean();

    return {
        authorized: true,
        dataSource: "mongodb_live",
        orders
    };
}

export async function getStaticProductSeedForRag() {
    let items = [];
    if (isDbConnected()) {
        try {
            items = await Product.find({ active: { $ne: false } })
                .select("name category source unit badge description affiliateUrl")
                .lean();
        } catch (_e) {
            items = [];
        }
    }
    if (items.length === 0) {
        items = getMasterSeedData();
    }
    // Strip volatile fields (price, originalPrice, stock, active) before RAG ingestion
    return items.map(p => ({
        name: p.name,
        category: p.category,
        source: p.source || "bmarket",
        unit: p.unit || "kg",
        badge: p.badge || "",
        description: p.description || "",
        affiliateUrl: p.affiliateUrl || "/product.html"
    }));
}

export async function retrieveLiveContextForQuestion(question, user = null) {
    const qLower = String(question || "").toLowerCase();
    const asksAboutOrder = /\b(order|orders|tracking|track|shipment|bm-\d+)\b/i.test(qLower);
    const asksAboutFarmer = /\b(farmer|farmers|grower|paderu|araku|tribal|farm direct|harvest)\b/i.test(qLower);
    const asksCatalog = /\b(price|cost|rate|rs|rupee|₹|stock|available|availability|in stock|buy|mango|coffee|honey|millet|tamarind|rice|apple|banana|tomato|pepper|spice|almond|fruit|vegetable|grain|oil|product)\b/i.test(qLower);

    let liveProducts = [];
    let productDataSource = null;
    let farmerListings = null;
    let orderResult = null;
    const factLines = [];

    const queryKeywords = extractKeywords(question);
    if (queryKeywords.length > 0 || (asksCatalog && !asksAboutOrder)) {
        const prodRes = await searchLiveProducts({ query: question, limit: 6 });
        if (prodRes.products.length > 0) {
            liveProducts = prodRes.products;
            productDataSource = prodRes.dataSource;
            factLines.push(`Live Catalog (${productDataSource}):`);
            for (const p of liveProducts) {
                const availText = p.available ? `In Stock (${p.stock} ${p.unit})` : "Out of Stock";
                factLines.push(`- ${p.name} [${p.source}/${p.category}]: ₹${p.price} per ${p.unit} (MRP ₹${p.originalPrice}), ${availText}`);
            }
        }
    }

    if (asksAboutFarmer && (queryKeywords.length > 0 || asksCatalog)) {
        farmerListings = await getFarmerListings({ query: question, limit: 6 });
        factLines.push(
            `Farmer Hub: ${farmerListings.farmerHub.leadFarmer}, ${farmerListings.farmerHub.region} (${farmerListings.farmerHub.phone})`
        );
        if (farmerListings.listings.length > 0 && liveProducts.length === 0) {
            for (const p of farmerListings.listings) {
                factLines.push(`- Direct Farm Item: ${p.name} — ₹${p.price}/${p.unit}, stock: ${p.stock}`);
            }
        }
    } else if (asksAboutFarmer) {
        factLines.push(
            "Farmer Hub: Bharath Kumar Vanapala, Main Road, Paderu & Araku Valley, Alluri Sitharama Raju District, Andhra Pradesh - 531024 (+91 7981850491)"
        );
    }

    if (asksAboutOrder) {
        const orderMatch = qLower.match(/\b(bm-[a-z0-9]+)\b/i);
        orderResult = await getAuthorizedOrders({
            user,
            orderId: orderMatch ? orderMatch[1].toUpperCase() : ""
        });
        if (!orderResult.authorized) {
            factLines.push("Order Access Notice: User is not authenticated; do not reveal any order details and advise logging in.");
        } else if (orderResult.orders.length > 0) {
            factLines.push("Authenticated Customer Orders (Live MongoDB):");
            for (const o of orderResult.orders) {
                factLines.push(`- Order #${o.orderId}: status=${o.status}, payment=${o.paymentMethod} (${o.paymentStatus}), total=₹${o.total}`);
            }
        } else {
            factLines.push("Authenticated Customer Orders: No matching orders found for this account.");
        }
    }

    const mongoProductsUsed = productDataSource === "mongodb_live" && liveProducts.length > 0;
    const mongoFarmerUsed = Boolean(
        asksAboutFarmer &&
        farmerListings?.dataSource === "mongodb_live" &&
        farmerListings.listings.length > 0 &&
        liveProducts.length === 0
    );
    const mongoOrdersUsed = Boolean(orderResult && orderResult.authorized && orderResult.dataSource === "mongodb_live");

    return {
        liveProducts,
        productDataSource,
        farmerListings,
        orderResult,
        mongoUsed: mongoProductsUsed || mongoFarmerUsed || mongoOrdersUsed,
        liveFactsText: factLines.join("\n")
    };
}
