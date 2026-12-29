// ========================================================
// B MARKET - HERO RAG AI ASSISTANT CLIENT
// Connects to /api/rag/ask (RAG + Live MongoDB + JWT Auth)
// ========================================================

(function () {
    "use strict";

    function getApiUrl(path) {
        if (typeof window !== "undefined" && typeof window.getBMarketApiUrl === "function") {
            return window.getBMarketApiUrl(path);
        }
        return path;
    }

    function getAuthToken() {
        if (typeof window !== "undefined" && typeof window.getBMarketAuthToken === "function") {
            return window.getBMarketAuthToken();
        }
        try {
            return localStorage.getItem("bmarket_token") || "";
        } catch (_e) {
            return "";
        }
    }

    function escapeHtml(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function formatAnswerHtml(text) {
        const safe = escapeHtml(text).trim();
        return safe
            .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
            .replace(/(^|[\s(])_([^_\n]+?)_(?=[.,!?\s)]|$)/g, "$1<em>$2</em>")
            .replace(/\n/g, "<br>");
    }

    document.addEventListener("DOMContentLoaded", () => {
        const widget = document.getElementById("bmarketRagWidget");
        const messagesEl = document.getElementById("ragMessages");
        const form = document.getElementById("ragChatForm");
        const input = document.getElementById("ragQuestionInput");
        const sendBtn = document.getElementById("ragSendBtn");
        const clearBtn = document.getElementById("ragClearBtn");
        const suggestionsEl = document.getElementById("ragSuggestions");
        const statusPill = document.getElementById("ragStatusPill");
        const statusText = document.getElementById("ragStatusText");

        if (!widget || !messagesEl || !form || !input || !sendBtn) return;

        let isBusy = false;
        let lastFailedQuestion = "";
        const initialWelcomeHtml = messagesEl.innerHTML;

        function scrollToBottom() {
            messagesEl.scrollTop = messagesEl.scrollHeight;
        }

        function setBusy(busy) {
            isBusy = busy;
            input.disabled = busy;
            sendBtn.disabled = busy;
            if (suggestionsEl) {
                suggestionsEl.querySelectorAll(".bm-chip").forEach(btn => {
                    btn.disabled = busy;
                });
            }
        }

        function appendUserMessage(text) {
            const msg = document.createElement("div");
            msg.className = "bm-msg bm-msg-user";
            msg.innerHTML = `<div class="bm-msg-bubble">${escapeHtml(text)}</div>`;
            messagesEl.appendChild(msg);
            scrollToBottom();
        }

        function appendLoadingMessage() {
            const msg = document.createElement("div");
            msg.className = "bm-msg bm-msg-ai";
            msg.id = "ragTypingIndicator";
            msg.innerHTML = `
                <div class="bm-msg-bubble">
                    <span class="bm-typing-dots" aria-label="Generating answer">
                        <span></span><span></span><span></span>
                    </span>
                    <span style="margin-left:6px;color:#64748b;font-size:11.5px;">Checking B Market knowledge &amp; live DB...</span>
                </div>
            `;
            messagesEl.appendChild(msg);
            scrollToBottom();
            return msg;
        }

        function buildSourceIndicatorsHtml(data) {
            const src = data && typeof data.sources === "object" && !Array.isArray(data.sources)
                ? data.sources
                : null;
            if (!src) return "";

            const rag = Boolean(src.rag);
            const gemini = Boolean(src.gemini);
            const mongodb = Boolean(src.mongodb);
            const ollama = Boolean(src.ollama);
            const marketAgent = Boolean(src.marketAgent);

            const badges = [];

            if (rag && gemini && mongodb && !ollama) {
                badges.push('<span class="bm-source-pill is-hybrid">🟣 RAG + Gemini + Live Database</span>');
            } else {
                if (rag) {
                    badges.push('<span class="bm-source-pill is-rag">🟢 B Market RAG</span>');
                }
                if (gemini) {
                    badges.push('<span class="bm-source-pill is-gemini">🔵 Gemini AI</span>');
                }
                if (ollama) {
                    badges.push('<span class="bm-source-pill is-ollama">🟠 Local AI (Ollama)</span>');
                }
                if (mongodb) {
                    badges.push('<span class="bm-source-pill is-mongodb">🗄️ Live Database</span>');
                }
            }

            if (marketAgent) {
                badges.push('<span class="bm-source-pill is-market-agent">📊 Market Intelligence</span>');
            }

            if (badges.length === 0) return "";
            return `<div class="bm-source-indicators" aria-label="Answer sources">${badges.join("")}</div>`;
        }

        function appendAiResponse(data) {
            const msg = document.createElement("div");
            msg.className = "bm-msg bm-msg-ai";

            let extrasHtml = "";

            // Render live MongoDB product chips (current price + stock)
            const liveProducts = data?.liveData?.products || [];
            if (Array.isArray(liveProducts) && liveProducts.length > 0) {
                const pills = liveProducts.slice(0, 3).map(p => {
                    const outCls = p.available ? "" : " out-stock";
                    const stockLabel = p.available ? `${p.stock} ${p.unit || "kg"} left` : "Out of stock";
                    const href = escapeHtml(p.affiliateUrl || "product.html");
                    const isExt = /^https?:\/\//i.test(p.affiliateUrl || "");
                    const targetAttr = isExt ? ' target="_blank" rel="noopener noreferrer"' : "";
                    return `<a href="${href}"${targetAttr} class="bm-live-pill${outCls}">₹${escapeHtml(p.price)}/${escapeHtml(p.unit || "kg")} &bull; ${escapeHtml(p.name)} (${escapeHtml(stockLabel)})</a>`;
                }).join("");
                extrasHtml += `<div class="bm-live-cards">${pills}</div>`;
            }

            // Render verified external Coffee & Pepper market reference chips (strictly separate from B Market retail)
            const mkt = data?.marketData;
            if (mkt && typeof mkt === "object") {
                const mktItems = [
                    ...(Array.isArray(mkt.coffee) ? mkt.coffee : []),
                    ...(Array.isArray(mkt.pepper) ? mkt.pepper : [])
                ];
                if (mkt.available && mktItems.length > 0) {
                    const mktPills = mktItems.slice(0, 3).map(item => {
                        const pctStr = item.overallPctDiff !== null && item.overallPctDiff !== undefined
                            ? ` (${item.overallPctDiff >= 0 ? "+" : ""}${item.overallPctDiff}%)`
                            : "";
                        return `<span class="bm-market-pill">📊 ${escapeHtml(item.grade)} ${escapeHtml(item.product)}: ₹${escapeHtml(Number(item.pricePerKg).toFixed(2))}/${escapeHtml(item.unit || "Rs/Kg")} &bull; ${escapeHtml(item.marketLocation)} &bull; ${escapeHtml(item.priceDate)}${escapeHtml(pctStr)}</span>`;
                    }).join("");
                    const updatedStr = mkt.lastUpdated ? new Date(mkt.lastUpdated).toLocaleString() : "";
                    const staleNote = mkt.stale ? " (Cached)" : "";
                    const metaHtml = `<div class="bm-market-meta">External Official Reference (${escapeHtml(mktItems[0].source || "Spices Board")})${updatedStr ? ` &bull; Updated: ${escapeHtml(updatedStr)}` : ""}${staleNote}</div>`;
                    extrasHtml += `<div class="bm-market-cards"><div class="bm-market-label">External Wholesale Market Reference</div>${mktPills}${metaHtml}</div>`;
                } else if (mkt.available === false && mkt.reason) {
                    extrasHtml += `<div class="bm-market-meta">⚠️ External market data unavailable: ${escapeHtml(mkt.reason)}</div>`;
                }
            }

            // Show login shortcut when user asks for private order info while logged out
            if (data?.liveData?.orderAccess && data.liveData.orderAccess.authorized === false) {
                extrasHtml += `<a href="login.html" class="bm-auth-hint-link">🔐 Login to view your orders &rarr;</a>`;
            }

            // Render clean page reference links without exposing technical scores/logs
            const rawCitations = Array.isArray(data?.citations)
                ? data.citations
                : (Array.isArray(data?.sources) ? data.sources : []);
            if (rawCitations.length > 0) {
                const seenUrls = new Set();
                const sourceTags = rawCitations.slice(0, 3).map(src => {
                    const title = escapeHtml(src.title || "B Market Page");
                    const rawUrl = src.pageUrl || src.sourceFile || "";
                    const cleanUrl = rawUrl.startsWith("/") ? rawUrl.slice(1) : rawUrl;
                    if (seenUrls.has(cleanUrl + title)) return "";
                    seenUrls.add(cleanUrl + title);
                    if (cleanUrl && !/^https?:/i.test(cleanUrl)) {
                        return `<a href="${escapeHtml(cleanUrl)}" class="bm-source-tag">📄 ${title}</a>`;
                    }
                    return `<span class="bm-source-tag">📄 ${title}</span>`;
                }).filter(Boolean).join("");
                if (sourceTags) {
                    extrasHtml += `<div class="bm-sources-row">${sourceTags}</div>`;
                }
            }

            const sourceIndicatorsHtml = buildSourceIndicatorsHtml(data);

            msg.innerHTML = `
                <div class="bm-msg-bubble">
                    <div>${formatAnswerHtml(data.answer || "No answer returned.")}</div>
                    ${extrasHtml}
                </div>
                ${sourceIndicatorsHtml}
            `;
            messagesEl.appendChild(msg);
            scrollToBottom();
        }

        function appendErrorMessage(errText, questionToRetry) {
            lastFailedQuestion = questionToRetry;
            const msg = document.createElement("div");
            msg.className = "bm-msg bm-msg-ai bm-msg-error";
            msg.innerHTML = `
                <div class="bm-msg-bubble">
                    <div>⚠️ ${escapeHtml(errText)}</div>
                    <button type="button" class="bm-retry-btn">↻ Retry</button>
                </div>
            `;
            const retryBtn = msg.querySelector(".bm-retry-btn");
            if (retryBtn) {
                retryBtn.addEventListener("click", () => {
                    msg.remove();
                    if (lastFailedQuestion && !isBusy) {
                        submitQuestion(lastFailedQuestion, true);
                    }
                });
            }
            messagesEl.appendChild(msg);
            scrollToBottom();
        }

        async function checkRagStatus() {
            if (!statusPill || !statusText) return;
            try {
                const res = await fetch(getApiUrl("/api/rag/health"), {
                    headers: { Accept: "application/json" }
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success) {
                    statusPill.classList.remove("is-offline");
                    const docCount = data?.ragService?.chroma?.documentCount;
                    const geminiReady = Boolean(data?.gemini?.liveKeyPresent);
                    const suffix = geminiReady ? "Gemini + Live DB" : "Live DB";
                    statusText.textContent = docCount ? `RAG (${docCount} docs) + ${suffix}` : `RAG + ${suffix}`;
                } else {
                    statusPill.classList.add("is-offline");
                    statusText.textContent = "Catalog Fallback";
                }
            } catch (_e) {
                statusPill.classList.add("is-offline");
                statusText.textContent = "Catalog Fallback";
            }
        }

        async function submitQuestion(rawQuestion, isRetry = false) {
            const question = String(rawQuestion || "").trim();
            if (!question || isBusy) return;

            if (!isRetry) {
                appendUserMessage(question);
                input.value = "";
            }

            setBusy(true);
            const loader = appendLoadingMessage();

            try {
                const headers = {
                    "Content-Type": "application/json",
                    Accept: "application/json"
                };
                const token = getAuthToken();
                if (token) {
                    headers["Authorization"] = `Bearer ${token}`;
                }

                const res = await fetch(getApiUrl("/api/rag/ask"), {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ question })
                });

                const data = await res.json().catch(() => ({}));
                loader.remove();

                if (!res.ok || !data.success) {
                    throw new Error(data.message || `Assistant unavailable (HTTP ${res.status})`);
                }

                appendAiResponse(data);
            } catch (err) {
                if (loader && loader.parentNode) loader.remove();
                appendErrorMessage(err.message || "Unable to reach B Market Assistant.", question);
            } finally {
                setBusy(false);
                input.focus();
            }
        }

        form.addEventListener("submit", (e) => {
            e.preventDefault();
            submitQuestion(input.value);
        });

        if (suggestionsEl) {
            suggestionsEl.addEventListener("click", (e) => {
                const chip = e.target.closest(".bm-chip");
                if (!chip || isBusy) return;
                const q = chip.getAttribute("data-question") || chip.textContent;
                submitQuestion(q);
            });
        }

        if (clearBtn) {
            clearBtn.addEventListener("click", () => {
                if (isBusy) return;
                messagesEl.innerHTML = initialWelcomeHtml;
                lastFailedQuestion = "";
                input.value = "";
                input.focus();
            });
        }

        checkRagStatus();
    });
})();
