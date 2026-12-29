const DEFAULT_LOCAL_MARKET_AGENT_URL = "http://127.0.0.1:8000";

let customInvokerForTests = null;
let cachedSnapshot = null;
let cachedAtMs = 0;

export function setMarketAgentInvokerForTests(fn) {
    customInvokerForTests = typeof fn === "function" ? fn : null;
}

export function resetMarketAgentCacheForTests() {
    cachedSnapshot = null;
    cachedAtMs = 0;
}

function isProductionEnv() {
    return String(process.env.NODE_ENV || "").trim().toLowerCase() === "production";
}

function getMarketAgentBaseUrl() {
    const raw = (process.env.MARKET_AGENT_URL || "").trim();
    if (!raw) {
        return isProductionEnv() ? "" : DEFAULT_LOCAL_MARKET_AGENT_URL;
    }
    if (raw.includes("YOUR_") || raw.includes("<") || raw.includes("placeholder")) {
        return "";
    }
    let parsed;
    try {
        parsed = new URL(raw);
    } catch (_e) {
        return "";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "";
    }
    return raw.replace(/\/+$/, "");
}

function getMarketAgentToken() {
    const raw = (process.env.MARKET_AGENT_TOKEN || "").trim();
    if (!raw || raw.startsWith("change_me")) return "";
    return raw;
}

function getTimeoutMs() {
    return Math.max(1500, parseInt(process.env.MARKET_AGENT_TIMEOUT_MS || "5000", 10) || 5000);
}

function getCacheTtlMs() {
    return Math.max(0, parseInt(process.env.MARKET_AGENT_CACHE_TTL_MS || "120000", 10) || 120000);
}

function getStaleTtlMs() {
    return Math.max(getCacheTtlMs(), parseInt(process.env.MARKET_AGENT_STALE_TTL_MS || "900000", 10) || 900000);
}

export function getMarketAgentConfigStatus() {
    const baseUrl = getMarketAgentBaseUrl();
    return {
        configured: Boolean(baseUrl || customInvokerForTests),
        hasUrl: Boolean(baseUrl),
        tokenConfigured: Boolean(getMarketAgentToken()),
        timeoutMs: getTimeoutMs(),
        cacheTtlMs: getCacheTtlMs()
    };
}

function isVerifiedOfficialEntry(item) {
    if (!item || typeof item !== "object") return false;
    if (item.is_official !== true) return false;
    const text = `${item.classification || ""} ${item.source || ""} ${item.grade || ""}`.toLowerCase();
    if (text.includes("hypothetical") || text.includes("demo")) return false;
    return typeof item.price_per_kg === "number" && Number.isFinite(item.price_per_kg);
}

function isVerifiedSeries(series) {
    if (!series || typeof series !== "object" || !series.has_data || !series.latest) return false;
    const srcText = `${series.source || ""} ${series.latest.data_classification || ""}`.toLowerCase();
    if (srcText.includes("hypothetical") || srcText.includes("demo")) return false;
    return typeof series.latest.avg_price === "number" && Number.isFinite(series.latest.avg_price);
}

async function fetchJson(endpointPath) {
    const baseUrl = getMarketAgentBaseUrl();
    if (!baseUrl) {
        throw new Error("MARKET_AGENT_URL is not configured.");
    }

    const headers = { Accept: "application/json" };
    const token = getMarketAgentToken();
    if (token) {
        headers["X-Market-Agent-Token"] = token;
    }

    const res = await fetch(`${baseUrl}${endpointPath}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(getTimeoutMs())
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const msg = data.detail || data.message || `Market agent returned HTTP ${res.status}`;
        const err = new Error(msg);
        err.statusCode = res.status;
        throw err;
    }
    return data;
}

function normalizeMarketSnapshot(pricesPayload, marketDataPayload) {
    const rawPepperPrices = Array.isArray(pricesPayload?.pepper) ? pricesPayload.pepper : [];
    const verifiedPepperPrices = rawPepperPrices.filter(isVerifiedOfficialEntry).map(item => ({
        product: item.product || "Black Pepper",
        grade: item.grade || "Unspecified",
        pricePerKg: Number(item.price_per_kg),
        prevPricePerKg: item.prev_price_per_kg !== null && item.prev_price_per_kg !== undefined ? Number(item.prev_price_per_kg) : null,
        changeAbs: item.change_abs ?? null,
        changePct: item.change_pct ?? null,
        unit: item.unit || "Rs/Kg",
        currency: pricesPayload?.currency || "INR",
        priceDate: item.price_date || "",
        retrievedAt: item.retrieved_at || pricesPayload?.last_collected_at || null,
        marketLocation: item.market_location || "",
        source: item.source || "Spices Board",
        trend: item.trend || "",
        verificationStatus: "verified_official"
    }));

    const rawCoffeePrices = Array.isArray(pricesPayload?.coffee) ? pricesPayload.coffee : [];
    const verifiedCoffeePrices = rawCoffeePrices.filter(isVerifiedOfficialEntry).map(item => ({
        product: item.product || "Coffee",
        grade: item.grade || "Unspecified",
        pricePerKg: Number(item.price_per_kg),
        prevPricePerKg: item.prev_price_per_kg !== null && item.prev_price_per_kg !== undefined ? Number(item.prev_price_per_kg) : null,
        changeAbs: item.change_abs ?? null,
        changePct: item.change_pct ?? null,
        unit: item.unit || "Rs/Kg",
        currency: pricesPayload?.currency || "INR",
        priceDate: item.price_date || "",
        retrievedAt: item.retrieved_at || pricesPayload?.last_collected_at || null,
        marketLocation: item.market_location || "",
        source: item.source || "",
        trend: item.trend || "",
        verificationStatus: "verified_official"
    }));

    const rawSeries = Array.isArray(marketDataPayload?.series) ? marketDataPayload.series : [];
    const verifiedSeries = rawSeries.filter(isVerifiedSeries).map(s => {
        const obs = Array.isArray(s.observations) ? s.observations.slice(-10) : [];
        return {
            grade: s.grade,
            marketLocation: [s.market_centre, s.state].filter(Boolean).join(", "),
            source: s.source,
            unit: s.unit || "Rs/Kg",
            validObservations: s.valid_observations || obs.length,
            excludedNullRows: s.excluded_null_rows || 0,
            earliestDate: s.earliest?.price_date || "",
            earliestPrice: s.earliest?.avg_price ?? null,
            latestDate: s.latest?.price_date || "",
            latestPrice: s.latest?.avg_price ?? null,
            latestMinPrice: s.latest?.min_price ?? null,
            latestMaxPrice: s.latest?.max_price ?? null,
            retrievedAt: s.latest?.retrieved_at || marketDataPayload?.last_collected_at || null,
            previousDate: s.previous?.price_date || null,
            previousPrice: s.previous?.avg_price ?? null,
            latestAbsDiff: s.latest_abs_diff ?? null,
            latestPctDiff: s.latest_pct_diff ?? null,
            overallAbsDiff: s.overall_abs_diff ?? null,
            overallPctDiff: s.overall_pct_diff ?? null,
            periodMean: s.period_mean ?? null,
            highestPrice: s.highest?.avg_price ?? null,
            highestDate: s.highest?.price_date || "",
            lowestPrice: s.lowest?.avg_price ?? null,
            lowestDate: s.lowest?.price_date || "",
            trendLabel: s.trend_label || "",
            reliabilityNote: s.reliability_note || "",
            observations: obs.map(o => ({
                date: o.price_date,
                avgPrice: o.avg_price,
                minPrice: o.min_price,
                maxPrice: o.max_price
            }))
        };
    });

    const spreads = Array.isArray(marketDataPayload?.spreads)
        ? marketDataPayload.spreads
        : (Array.isArray(pricesPayload?.spreads) ? pricesPayload.spreads : []);

    const lastCollectedAt =
        marketDataPayload?.last_collected_at ||
        pricesPayload?.last_collected_at ||
        verifiedPepperPrices.map(p => p.retrievedAt).filter(Boolean).sort().pop() ||
        null;

    const coffeeAvailable = verifiedCoffeePrices.length > 0;
    const pepperAvailable = verifiedPepperPrices.length > 0 || verifiedSeries.length > 0;

    return {
        available: coffeeAvailable || pepperAvailable,
        stale: false,
        reason: null,
        fetchedAt: new Date().toISOString(),
        lastCollectedAt,
        officialNotice:
            marketDataPayload?.official_notice ||
            "Spices Board indicative market references (not guaranteed buyer quotations). Historical summary only.",
        coffeeAvailable,
        coffeeNotice:
            pricesPayload?.coffee_status?.reason ||
            marketDataPayload?.coffee_status?.reason ||
            "Verified external Coffee market prices are currently unavailable (no official live coffee price collector is configured).",
        pepperAvailable,
        coffeePrices: verifiedCoffeePrices,
        pepperPrices: verifiedPepperPrices,
        pepperSeries: verifiedSeries,
        spreads
    };
}

export async function checkMarketAgentHealth() {
    if (customInvokerForTests) {
        return { ok: true, status: "ok", mode: "test_invoker" };
    }
    const baseUrl = getMarketAgentBaseUrl();
    if (!baseUrl) {
        return { ok: false, configured: false, reason: "MARKET_AGENT_URL is not configured." };
    }
    try {
        const health = await fetchJson("/api/health");
        return {
            ok: health.status === "ok",
            configured: true,
            ...health
        };
    } catch (err) {
        return {
            ok: false,
            configured: true,
            error: err.message
        };
    }
}

export async function fetchVerifiedMarketSnapshot({ forceRefresh = false } = {}) {
    const now = Date.now();
    const cacheTtl = getCacheTtlMs();

    if (!forceRefresh && !customInvokerForTests && cachedSnapshot && cacheTtl > 0 && (now - cachedAtMs) < cacheTtl) {
        return cachedSnapshot;
    }

    try {
        let pricesPayload;
        let marketDataPayload;

        if (customInvokerForTests) {
            const out = await customInvokerForTests();
            pricesPayload = out?.prices || {};
            marketDataPayload = out?.marketData || {};
        } else {
            const [pricesRes, marketDataRes] = await Promise.all([
                fetchJson("/api/prices?verified_only=true"),
                fetchJson("/api/market-data?verified_only=true")
            ]);
            pricesPayload = pricesRes;
            marketDataPayload = marketDataRes;
        }

        const snapshot = normalizeMarketSnapshot(pricesPayload, marketDataPayload);
        if (!customInvokerForTests) {
            cachedSnapshot = snapshot;
            cachedAtMs = now;
        }
        return snapshot;
    } catch (err) {
        if (!customInvokerForTests && cachedSnapshot && (now - cachedAtMs) < getStaleTtlMs()) {
            return {
                ...cachedSnapshot,
                stale: true,
                reason: `Live market agent temporarily unreachable (${err.message}); showing cached verified snapshot from ${cachedSnapshot.fetchedAt}.`
            };
        }

        return {
            available: false,
            stale: false,
            reason: err.message || "Coffee & Pepper market intelligence service is currently unavailable.",
            fetchedAt: new Date().toISOString(),
            lastCollectedAt: null,
            officialNotice: "",
            coffeeAvailable: false,
            coffeeNotice: "Verified external Coffee market prices are currently unavailable.",
            pepperAvailable: false,
            coffeePrices: [],
            pepperPrices: [],
            pepperSeries: [],
            spreads: []
        };
    }
}

export function formatMarketFactsText(snapshot) {
    if (!snapshot) return "";

    if (!snapshot.available) {
        return (
            `[EXTERNAL_MARKET_INTELLIGENCE_STATUS]\n` +
            `Status: UNAVAILABLE (${snapshot.reason || "Service unreachable"})\n` +
            `Rule: Do NOT invent any external Coffee or Pepper market prices. State clearly that verified external market data is temporarily unavailable.`
        );
    }

    const lines = [
        "[EXTERNAL_MARKET_INTELLIGENCE (Verified Official Market References — SEPARATE from B Market retail & farmer procurement prices)]",
        `Notice: ${snapshot.officialNotice}`,
        `Last Collected At (UTC): ${snapshot.lastCollectedAt || "Unknown"}`
    ];

    if (snapshot.stale && snapshot.reason) {
        lines.push(`Freshness Warning: ${snapshot.reason}`);
    }

    lines.push("");
    if (snapshot.coffeeAvailable && snapshot.coffeePrices.length > 0) {
        lines.push("Verified External Coffee Market Prices:");
        for (const c of snapshot.coffeePrices) {
            lines.push(
                `- ${c.product} (${c.grade}) | Location: ${c.marketLocation} | ` +
                `Price: ₹${c.pricePerKg.toFixed(2)} ${c.unit} | Date: ${c.priceDate} | ` +
                `Source: ${c.source} | Last Updated: ${c.retrievedAt || snapshot.lastCollectedAt || "N/A"}`
            );
        }
    } else {
        lines.push(`Verified External Coffee Market Prices: UNAVAILABLE — ${snapshot.coffeeNotice}`);
    }

    lines.push("");
    if (snapshot.pepperSeries.length > 0) {
        lines.push("Verified External Black Pepper Market Prices & Historical Analysis:");
        for (const s of snapshot.pepperSeries) {
            const overallPct = s.overallPctDiff !== null ? `${s.overallPctDiff >= 0 ? "+" : ""}${s.overallPctDiff}%` : "N/A";
            const overallAbs = s.overallAbsDiff !== null ? `${s.overallAbsDiff >= 0 ? "+" : ""}${s.overallAbsDiff}` : "N/A";
            const stepPct = s.latestPctDiff !== null ? `${s.latestPctDiff >= 0 ? "+" : ""}${s.latestPctDiff}%` : "N/A";
            lines.push(
                `- ${s.grade} Black Pepper | Location: ${s.marketLocation} | Source: ${s.source} | Unit: ${s.unit}\n` +
                `  Latest Price: ₹${Number(s.latestPrice).toFixed(2)} ${s.unit} (Price Date: ${s.latestDate}, Last Collected: ${s.retrievedAt || snapshot.lastCollectedAt || "N/A"})\n` +
                `  Historical Window (${s.earliestDate} to ${s.latestDate}, ${s.validObservations} valid obs, ${s.excludedNullRows} NULL excluded): ` +
                `Mean=₹${Number(s.periodMean).toFixed(2)}, High=₹${Number(s.highestPrice).toFixed(2)} (${s.highestDate}), Low=₹${Number(s.lowestPrice).toFixed(2)} (${s.lowestDate})\n` +
                `  Movement: Overall ${overallAbs} ${s.unit} (${overallPct}), Latest Step ${stepPct}, Trend=${s.trendLabel}\n` +
                `  Reliability Note: ${s.reliabilityNote}`
            );
            if (s.observations.length > 0) {
                const hist = s.observations.map(o => `${o.date}: ₹${Number(o.avgPrice).toFixed(2)}`).join(", ");
                lines.push(`  Recent History: ${hist}`);
            }
        }
    } else if (snapshot.pepperPrices.length > 0) {
        lines.push("Verified External Black Pepper Market Prices:");
        for (const p of snapshot.pepperPrices) {
            lines.push(
                `- ${p.product} (${p.grade}) | Location: ${p.marketLocation} | ` +
                `Price: ₹${p.pricePerKg.toFixed(2)} ${p.unit} | Date: ${p.priceDate} | ` +
                `Source: ${p.source} | Last Updated: ${p.retrievedAt || snapshot.lastCollectedAt || "N/A"}`
            );
        }
    } else {
        lines.push("Verified External Black Pepper Market Prices: UNAVAILABLE.");
    }

    if (snapshot.spreads.length > 0) {
        lines.push("");
        lines.push("Garbled vs. Ungarbled Grade Spreads:");
        for (const sp of snapshot.spreads) {
            const loc = [sp.market_centre, sp.state].filter(Boolean).join(", ");
            const pct = sp.pct_diff !== null && sp.pct_diff !== undefined ? `${sp.pct_diff >= 0 ? "+" : ""}${sp.pct_diff}%` : "N/A";
            lines.push(
                `- ${loc} [${sp.source}] (${sp.garbled_date}): Garbled=₹${Number(sp.garbled_price).toFixed(2)} ${sp.unit}, ` +
                `Ungarbled=₹${Number(sp.ungarbled_price).toFixed(2)} ${sp.unit}, Spread=${sp.spread >= 0 ? "+" : ""}${sp.spread} ${sp.unit} (${pct})`
            );
        }
    }

    return lines.join("\n");
}
