import fs from "fs";
import path from "path";
import assert from "assert";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve("backend/.env") });

const BASE = "http://127.0.0.1:5001";
const ADMIN_KEY = process.env.RAG_INTERNAL_TOKEN;

async function req(urlPath, { method = "GET", headers = {}, body = null } = {}) {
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
    console.log("🧪 PHASE C VERIFICATION SUITE");
    console.log("====================================================\n");

    // 1. Health Check
    const health = await req("/api/rag/health");
    console.log("1. GET /api/rag/health ->", health.status, "db=", health.data.database, "ollama=", health.data.ragService?.ollama?.modelAvailable);
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.success, true);

    // 2. Security: unauthenticated ingest -> 401
    const unauthIngest = await req("/api/rag/ingest", { method: "POST", body: { includePages: true } });
    console.log("2. Unauth POST /api/rag/ingest ->", unauthIngest.status);
    assert.strictEqual(unauthIngest.status, 401);

    // 3. Security: unauthenticated live orders -> 401
    const unauthOrders = await req("/api/rag/live/orders");
    console.log("3. Unauth GET /api/rag/live/orders ->", unauthOrders.status);
    assert.strictEqual(unauthOrders.status, 401);

    // 4. Register/Login customer & check 403 on admin ingest
    const uniq = Date.now().toString().slice(-6);
    const reg = await req("/api/auth/register", {
        method: "POST",
        body: {
            name: "PhaseC Customer",
            email: `phasec_${uniq}@example.com`,
            mobile: `97${uniq}12`,
            password: "Password@123"
        }
    });
    assert.strictEqual(reg.status, 201);
    const customerToken = reg.data.token;

    const custIngest = await req("/api/rag/ingest", {
        method: "POST",
        headers: { Authorization: `Bearer ${customerToken}` },
        body: { includePages: true }
    });
    console.log("4. Customer-role POST /api/rag/ingest ->", custIngest.status);
    assert.strictEqual(custIngest.status, 403);

    // 5. Security: SSRF URL block
    const ssrfAttempt = await req("/api/rag/ingest", {
        method: "POST",
        headers: { "X-RAG-Admin-Key": ADMIN_KEY },
        body: {
            includePages: false,
            includePolicies: false,
            includeProducts: false,
            urls: ["http://169.254.169.254/latest/meta-data/"]
        }
    });
    console.log("5. SSRF URL block ->", ssrfAttempt.status, ssrfAttempt.data.message);
    assert.strictEqual(ssrfAttempt.status, 403);

    // 6. Full B-Market Ingestion (HTML pages + policies + static product guides)
    const ingest1 = await req("/api/rag/ingest", {
        method: "POST",
        headers: { "X-RAG-Admin-Key": ADMIN_KEY },
        body: { includePages: true, includePolicies: true, includeProducts: true }
    });
    console.log("6. First full ingestion ->", ingest1.status, ingest1.data.summary, "store=", ingest1.data.store);
    assert.strictEqual(ingest1.status, 200);
    assert.ok(ingest1.data.store.documentCount >= 15);
    assert.ok(ingest1.data.store.chunkCount >= 20);

    // 7. Duplicate Detection on re-ingestion
    const ingest2 = await req("/api/rag/ingest", {
        method: "POST",
        headers: { "X-RAG-Admin-Key": ADMIN_KEY },
        body: { includePages: true, includePolicies: true, includeProducts: true }
    });
    console.log("7. Duplicate check re-ingestion ->", ingest2.status, ingest2.data.summary);
    assert.strictEqual(ingest2.status, 200);
    assert.strictEqual(ingest2.data.summary.indexed, 0);
    assert.strictEqual(ingest2.data.summary.updated, 0);
    assert.ok(ingest2.data.summary.skippedDuplicate >= 15);

    // 8. List documents & verify metadata
    const docsList = await req("/api/rag/documents", {
        headers: { "X-RAG-Admin-Key": ADMIN_KEY }
    });
    console.log("8. GET /api/rag/documents ->", docsList.status, "count=", docsList.data.documentCount);
    assert.strictEqual(docsList.status, 200);
    const sampleDoc = docsList.data.documents[0];
    assert.ok(sampleDoc.pageUrl && sampleDoc.title && sampleDoc.ingestedAt && sampleDoc.contentHash);

    // 9. Document Create -> Update -> Duplicate Skip -> Delete CRUD cycle
    const docId = "test:phase-c-lifecycle";
    const createCustom = await req(`/api/rag/documents/${encodeURIComponent(docId)}`, {
        method: "PUT",
        headers: { "X-RAG-Admin-Key": ADMIN_KEY },
        body: {
            title: "Phase C Test Policy",
            text: "B Market Paderu growers harvest fresh organic honey every Tuesday morning.",
            pageUrl: "/contact.html",
            docType: "faq",
            category: "test"
        }
    });
    console.log("9a. Create custom doc ->", createCustom.status, createCustom.data.result?.status);
    assert.strictEqual(createCustom.status, 200);

    const updateSame = await req(`/api/rag/documents/${encodeURIComponent(docId)}`, {
        method: "PUT",
        headers: { "X-RAG-Admin-Key": ADMIN_KEY },
        body: {
            title: "Phase C Test Policy",
            text: "B Market Paderu growers harvest fresh organic honey every Tuesday morning.",
            pageUrl: "/contact.html",
            docType: "faq",
            category: "test"
        }
    });
    console.log("9b. Re-update unchanged doc ->", updateSame.data.result?.status);
    assert.strictEqual(updateSame.data.result?.status, "skipped_duplicate");

    const updateChanged = await req(`/api/rag/documents/${encodeURIComponent(docId)}`, {
        method: "PUT",
        headers: { "X-RAG-Admin-Key": ADMIN_KEY },
        body: {
            title: "Phase C Test Policy v2",
            text: "B Market Paderu growers harvest fresh organic honey every Tuesday and Friday morning.",
            pageUrl: "/contact.html",
            docType: "faq",
            category: "test"
        }
    });
    console.log("9c. Update changed doc ->", updateChanged.data.result?.status);
    assert.strictEqual(updateChanged.data.result?.status, "updated");

    const delDoc = await req(`/api/rag/documents/${encodeURIComponent(docId)}`, {
        method: "DELETE",
        headers: { "X-RAG-Admin-Key": ADMIN_KEY }
    });
    console.log("9d. Delete test doc ->", delDoc.status, "deletedChunks=", delDoc.data.deletedChunks);
    assert.strictEqual(delDoc.status, 200);
    assert.ok(delDoc.data.deletedChunks >= 1);

    // 10. Live MongoDB Bridge checks
    const liveProds = await req("/api/rag/live/products?search=mango");
    console.log("10a. Live MongoDB products (mango) ->", liveProds.status, "source=", liveProds.data.dataSource, "first=", liveProds.data.products[0]?.name, "₹" + liveProds.data.products[0]?.price, "stock=" + liveProds.data.products[0]?.stock);
    assert.strictEqual(liveProds.status, 200);
    assert.ok(liveProds.data.products.length > 0);

    const liveFarmers = await req("/api/rag/live/farmers");
    console.log("10b. Live farmer listings ->", liveFarmers.status, "count=", liveFarmers.data.listings.length);
    assert.strictEqual(liveFarmers.status, 200);

    const authOrders = await req("/api/rag/live/orders", {
        headers: { Authorization: `Bearer ${customerToken}` }
    });
    console.log("10c. Authenticated customer orders ->", authOrders.status, "authorized=", authOrders.data.authorized);
    assert.strictEqual(authOrders.status, 200);
    assert.strictEqual(authOrders.data.authorized, true);

    // 11. /api/rag/ask with ChromaDB + Ollama qwen2.5:3b + Live MongoDB
    const askPolicy = await req("/api/rag/ask", {
        method: "POST",
        body: { question: "What payment methods does B Market accept and how long does delivery take?" }
    });
    console.log("11a. POST /api/rag/ask (policy) ->", askPolicy.status, "mode=", askPolicy.data.mode, "sources=", askPolicy.data.sources?.length);
    console.log("     Answer:", askPolicy.data.answer);
    assert.strictEqual(askPolicy.status, 200);
    assert.strictEqual(askPolicy.data.success, true);

    const askLivePrice = await req("/api/rag/ask", {
        method: "POST",
        body: { question: "What is the current price and stock of Organic Sweet Mangoes?" }
    });
    console.log("11b. POST /api/rag/ask (live price/stock) ->", askLivePrice.status, "mode=", askLivePrice.data.mode, "liveCount=", askLivePrice.data.liveData?.products?.length);
    console.log("     Answer:", askLivePrice.data.answer);
    assert.strictEqual(askLivePrice.status, 200);

    const askOrderUnauth = await req("/api/rag/ask", {
        method: "POST",
        body: { question: "What is my order status?" }
    });
    console.log("11c. POST /api/rag/ask (unauth order check) ->", askOrderUnauth.status, "orderAuthorized=", askOrderUnauth.data.liveData?.orderAccess?.authorized);
    assert.strictEqual(askOrderUnauth.data.liveData?.orderAccess?.authorized, false);

    // 12. Existing B Market APIs intact
    for (const p of ["/api/health", "/api/products", "/api/enquiry/status"]) {
        const r = await req(p);
        assert.strictEqual(r.status, 200, `${p} failed`);
    }
    console.log("12. Existing B Market APIs (/api/health, /api/products, /api/enquiry/status) -> ALL 200 OK");
    console.log("\n🎉 ALL PHASE C TESTS PASSED!");
}

run().catch(err => {
    console.error("❌ Phase C Test Failed:", err);
    process.exit(1);
});
