const DEFAULT_RAG_URL = "http://127.0.0.1:8001";

function getRagBaseUrl() {
    return (process.env.RAG_SERVICE_URL || DEFAULT_RAG_URL).trim().replace(/\/+$/, "");
}

function getRagToken() {
    return (process.env.RAG_INTERNAL_TOKEN || "").trim();
}

export function validateApprovedBMarketUrls(urls) {
    if (!Array.isArray(urls)) {
        throw new Error("urls must be an array.");
    }
    const rawHosts = process.env.RAG_APPROVED_HOSTS || "bmrket.netlify.app,localhost,127.0.0.1";
    const allowedHosts = new Set(rawHosts.split(",").map(h => h.trim().toLowerCase()).filter(Boolean));
    const allowedPorts = new Set(["", "5000", "5001", "5500", "8080"]);

    return urls.map(raw => {
        const str = String(raw || "").trim();
        let parsed;
        try {
            parsed = new URL(str);
        } catch (_e) {
            throw new Error(`Invalid URL: ${str}`);
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error(`Blocked URL protocol: ${parsed.protocol}`);
        }
        if (parsed.username || parsed.password) {
            throw new Error("URLs containing credentials are not permitted.");
        }
        const host = parsed.hostname.toLowerCase();
        if (!allowedHosts.has(host)) {
            throw new Error(`Unapproved domain '${host}'. Extraction is restricted to B Market domains.`);
        }
        if ((host === "127.0.0.1" || host === "localhost") && !allowedPorts.has(parsed.port)) {
            throw new Error(`Unapproved local port '${parsed.port}' for '${host}'.`);
        }
        return str;
    });
}

async function ragFetch(path, { method = "GET", body = null, timeoutMs = 15000, requireToken = true } = {}) {
    const token = getRagToken();
    if (requireToken && !token) {
        throw new Error("RAG_INTERNAL_TOKEN is not configured in backend environment.");
    }

    const headers = { Accept: "application/json" };
    if (requireToken && token) {
        headers["X-RAG-Token"] = token;
    }
    if (body !== null) {
        headers["Content-Type"] = "application/json";
    }

    const res = await fetch(`${getRagBaseUrl()}${path}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs)
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const msg = data.detail || data.message || `RAG service returned HTTP ${res.status}`;
        const err = new Error(msg);
        err.statusCode = res.status;
        throw err;
    }
    return data;
}

export function checkRagHealth() {
    return ragFetch("/health", { method: "GET", timeoutMs: 5000, requireToken: false });
}

export function listRagDocuments() {
    return ragFetch("/documents", { method: "GET", timeoutMs: 10000 });
}

export function ingestRagContent(payload) {
    return ragFetch("/ingest", { method: "POST", body: payload, timeoutMs: 120000 });
}

export function updateRagDocument(docId, payload) {
    return ragFetch(`/documents/${encodeURIComponent(docId)}`, {
        method: "PUT",
        body: payload,
        timeoutMs: 30000
    });
}

export function deleteRagDocument(docId) {
    return ragFetch(`/documents/${encodeURIComponent(docId)}`, {
        method: "DELETE",
        timeoutMs: 15000
    });
}

export function searchRagKnowledge(question, topK = 5) {
    return ragFetch("/search", {
        method: "POST",
        body: { question, top_k: topK },
        timeoutMs: 15000
    });
}

export function generateRagAnswer(question, liveFacts = "", topK = 5, marketFacts = "") {
    return ragFetch("/generate", {
        method: "POST",
        body: {
            question,
            top_k: topK,
            live_facts: liveFacts || undefined,
            market_facts: marketFacts || undefined
        },
        timeoutMs: 45000
    });
}
