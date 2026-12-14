"""Content extraction & ingestion orchestrator for B Market website, FAQs, policies, and static catalog docs."""

from __future__ import annotations

from typing import Any
import httpx

from . import chunker, config, security, vector_store

BUILTIN_KNOWLEDGE_DOCS: list[dict[str, str]] = [
    {
        "docId": "policy:delivery-shipping",
        "title": "B Market Delivery Schedule & Freshness Guarantee",
        "pageUrl": "/index.html#About",
        "docType": "policy",
        "category": "delivery",
        "text": (
            "B Market delivers farm-fresh fruits, vegetables, grains, millets, spices, honey, and Araku coffee "
            "directly from Paderu and Araku Valley growers to your doorstep within 24 to 48 hours. "
            "Produce is harvested fresh daily without harmful chemical preservatives or middleman markups, "
            "and packed hygienically for quick local dispatch across Andhra Pradesh and supported delivery pincodes."
        ),
    },
    {
        "docId": "policy:payments-cod",
        "title": "B Market Payment Methods (UPI, Cards & Cash on Delivery)",
        "pageUrl": "/payment.html",
        "docType": "policy",
        "category": "payments",
        "text": (
            "B Market accepts Instant UPI & QR Payments (Google Pay, PhonePe, Paytm), Credit/Debit Cards, "
            "Net Banking, and Cash on Delivery (COD). After checkout on checkout.html, customers complete payment "
            "on payment.html and receive an order confirmation ID (BM-...) along with an email invoice when an email address is provided."
        ),
    },
    {
        "docId": "policy:farmer-sourcing-paderu",
        "title": "Direct Farmer Sourcing — Paderu & Araku Valley",
        "pageUrl": "/contact.html",
        "docType": "policy",
        "category": "farmers",
        "text": (
            "B Market's headquarters and farmer hub is located at Main Road, Paderu, Alluri Sitharama Raju District, "
            "Andhra Pradesh - 531024. Operating hours are Monday to Sunday, 7:00 AM to 9:00 PM. "
            "Customers and wholesale buyers can reach Farmer Bharath Kumar Vanapala directly via phone/WhatsApp at "
            "+91 7981850491 or email bharathkumarvanapala@gmail.com, or submit the Direct Farmer Enquiry form on contact.html."
        ),
    },
    {
        "docId": "policy:auxiliary-partners",
        "title": "Amazon & Flipkart Auxiliary Partner Deals",
        "pageUrl": "/product.html",
        "docType": "policy",
        "category": "partners",
        "text": (
            "Alongside B Market's direct farm-fresh harvests (source: bmarket), B Market curates complementary "
            "auxiliary products from Amazon and Flipkart—such as California almonds, walnuts, dates, basmati rice, "
            "turmeric, black pepper, organic manures, cocopeat, and gardening kits. Auxiliary items include verified "
            "partner links so shoppers can browse both local tribal produce and household staples in one marketplace."
        ),
    },
    {
        "docId": "faq:how-to-order-and-track",
        "title": "How to Order, Login, and Track Orders on B Market",
        "pageUrl": "/order-history.html",
        "docType": "faq",
        "category": "instructions",
        "text": (
            "To place an order on B Market: 1) Browse categories or search items on index.html, category.html, or product.html. "
            "2) Click Add to Cart to manage quantities in cart.html. 3) Register or log in via login.html or register.html for "
            "saved delivery address autofill. 4) Complete delivery details in checkout.html and confirm payment in payment.html. "
            "5) View your recent order history and status on order-history.html."
        ),
    },
]


def ingest_workspace_pages(force: bool = False) -> list[dict[str, Any]]:
    """Extract and ingest approved HTML and documentation files from the B Market workspace."""
    results: list[dict[str, Any]] = []

    for entry in config.APPROVED_WORKSPACE_PAGES:
        file_path = security.resolve_safe_workspace_file(entry["relPath"])
        if not file_path.exists():
            results.append({
                "docId": entry["docId"],
                "status": "skipped_missing",
                "pageUrl": entry["pageUrl"],
            })
            continue

        raw_content = file_path.read_text(encoding="utf-8", errors="ignore")
        if file_path.suffix.lower() in (".html", ".htm"):
            title, body_text = chunker.extract_html_document(raw_content, fallback_title=entry["docId"])
            doc_type = "webpage"
        else:
            title = f"B Market Documentation ({entry['relPath']})"
            body_text = chunker.normalize_text(raw_content)
            doc_type = "documentation"

        outcome = vector_store.upsert_document(
            doc_id=entry["docId"],
            title=title,
            text=body_text,
            page_url=entry["pageUrl"],
            doc_type=doc_type,
            category=entry["category"],
            force=force,
        )
        results.append(outcome)

    return results


def ingest_builtin_policies(force: bool = False) -> list[dict[str, Any]]:
    """Ingest B Market store FAQs, policies, and customer instructions."""
    results: list[dict[str, Any]] = []
    for doc in BUILTIN_KNOWLEDGE_DOCS:
        outcome = vector_store.upsert_document(
            doc_id=doc["docId"],
            title=doc["title"],
            text=doc["text"],
            page_url=doc["pageUrl"],
            doc_type=doc["docType"],
            category=doc["category"],
            force=force,
        )
        results.append(outcome)
    return results


def ingest_static_product_docs(products: list[dict[str, Any]], force: bool = False) -> list[dict[str, Any]]:
    """
    Ingest ONLY static descriptive product metadata into ChromaDB.
    Volatile fields (price, originalPrice, stock, active) are intentionally excluded
    so live prices and stock always come directly from MongoDB.
    """
    results: list[dict[str, Any]] = []
    for item in products:
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        slug = "".join(ch.lower() if ch.isalnum() else "-" for ch in name).strip("-")[:70]
        doc_id = f"product-doc:{slug}"
        category = str(item.get("category") or "produce").strip().lower()
        source = str(item.get("source") or "bmarket").strip().lower()
        unit = str(item.get("unit") or "kg").strip()
        badge = str(item.get("badge") or "").strip()
        description = str(item.get("description") or "").strip()
        page_url = str(item.get("affiliateUrl") or "/product.html").strip()

        source_label = {
            "bmarket": "B Market Direct Farm Fresh (Paderu / Araku Valley)",
            "amazon": "Amazon Auxiliary Partner Product",
            "flipkart": "Flipkart Auxiliary Partner Product",
        }.get(source, source)

        static_text = (
            f"Product Name: {name}\n"
            f"Category: {category}\n"
            f"Source Channel: {source_label}\n"
            f"Standard Unit: {unit}\n"
            f"Highlight: {badge}\n"
            f"Overview: {description}\n"
            "Note: Check live MongoDB catalog for current price, discount, and stock quantity."
        )

        outcome = vector_store.upsert_document(
            doc_id=doc_id,
            title=f"{name} ({category})",
            text=static_text,
            page_url=page_url,
            doc_type="product_guide",
            category=category,
            force=force,
        )
        results.append(outcome)
    return results


async def ingest_approved_urls(urls: list[str], force: bool = False) -> list[dict[str, Any]]:
    """Fetch and ingest validated B Market URLs with SSRF & redirect protection."""
    results: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
        for raw_url in urls:
            safe_url = security.validate_bmarket_url(raw_url)
            resp = await client.get(safe_url, headers={"User-Agent": "BMarket-RAG-Ingestor/1.0"})
            if resp.is_redirect or resp.status_code >= 400:
                results.append({
                    "docId": f"url:{safe_url}",
                    "pageUrl": safe_url,
                    "status": f"skipped_http_{resp.status_code}",
                    "chunkCount": 0,
                })
                continue

            title, body_text = chunker.extract_html_document(resp.text, fallback_title=safe_url)
            doc_slug = "".join(ch if ch.isalnum() or ch in "._-" else "-" for ch in safe_url)[:90]
            outcome = vector_store.upsert_document(
                doc_id=f"url:{doc_slug}",
                title=title,
                text=body_text,
                page_url=safe_url,
                doc_type="webpage",
                category="web_extract",
                force=force,
            )
            results.append(outcome)
    return results
