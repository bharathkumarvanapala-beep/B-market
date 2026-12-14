"""Configuration loader for B Market internal RAG microservice."""

import os
from pathlib import Path
from dotenv import load_dotenv

RAG_SERVICE_DIR = Path(__file__).resolve().parent
BACKEND_DIR = RAG_SERVICE_DIR.parent
PROJECT_ROOT = BACKEND_DIR.parent

# Load environment variables from backend/.env first, then root .env (never overwrite process env)
load_dotenv(BACKEND_DIR / ".env", override=False)
load_dotenv(PROJECT_ROOT / ".env", override=False)

RAG_HOST = os.getenv("RAG_HOST", "127.0.0.1").strip()
RAG_PORT = int(os.getenv("RAG_PORT", "8001"))

# Shared internal authentication secret between Express backend and RAG service
RAG_INTERNAL_TOKEN = os.getenv("RAG_INTERNAL_TOKEN", "").strip()

# Persistent ChromaDB storage directory inside backend/rag_service/
_raw_chroma_dir = os.getenv("CHROMA_PERSIST_DIR", "").strip()
CHROMA_PERSIST_DIR = (
    Path(_raw_chroma_dir).resolve()
    if _raw_chroma_dir
    else (RAG_SERVICE_DIR / "chroma_db").resolve()
)
CHROMA_COLLECTION_NAME = os.getenv("CHROMA_COLLECTION_NAME", "bmarket_knowledge").strip()

# Sentence Transformers embedding model
EMBEDDING_MODEL_NAME = os.getenv("EMBEDDING_MODEL_NAME", "all-MiniLM-L6-v2").strip()

# Local Ollama configuration for grounded answer generation
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip().rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5:3b").strip()

# Minimum cosine similarity score (0..1) required to pass relevance filtering
RAG_MIN_RELEVANCE_SCORE = float(os.getenv("RAG_MIN_RELEVANCE_SCORE", "0.49"))

# Chunking defaults
CHUNK_SIZE = int(os.getenv("RAG_CHUNK_SIZE", "700"))
CHUNK_OVERLAP = int(os.getenv("RAG_CHUNK_OVERLAP", "120"))

# Approved B Market web hosts for strict SSRF protection
_raw_hosts = os.getenv(
    "RAG_APPROVED_HOSTS",
    "bmrket.netlify.app,localhost,127.0.0.1",
)
APPROVED_BMARKET_HOSTS = {
    h.strip().lower() for h in _raw_hosts.split(",") if h.strip()
}

# Explicit allowlist of active B Market pages/docs inside PROJECT_ROOT to ingest
APPROVED_WORKSPACE_PAGES = [
    {"docId": "page:index.html", "relPath": "index.html", "pageUrl": "/index.html", "category": "storefront"},
    {"docId": "page:product.html", "relPath": "product.html", "pageUrl": "/product.html", "category": "catalog"},
    {"docId": "page:category.html", "relPath": "category.html", "pageUrl": "/category.html", "category": "categories"},
    {"docId": "page:product-details.html", "relPath": "product-details.html", "pageUrl": "/product-details.html", "category": "catalog"},
    {"docId": "page:contact.html", "relPath": "contact.html", "pageUrl": "/contact.html", "category": "support"},
    {"docId": "page:gallery.html", "relPath": "gallery.html", "pageUrl": "/gallery.html", "category": "farm_gallery"},
    {"docId": "page:cart.html", "relPath": "cart.html", "pageUrl": "/cart.html", "category": "checkout"},
    {"docId": "page:checkout.html", "relPath": "checkout.html", "pageUrl": "/checkout.html", "category": "checkout"},
    {"docId": "page:payment.html", "relPath": "payment.html", "pageUrl": "/payment.html", "category": "payments"},
    {"docId": "page:order-history.html", "relPath": "order-history.html", "pageUrl": "/order-history.html", "category": "orders"},
    {"docId": "page:my-market-news", "relPath": "my market/index.html", "pageUrl": "/my%20market/index.html", "category": "market_news"},
    {"docId": "doc:README.md", "relPath": "README.md", "pageUrl": "/README.md", "category": "documentation"},
]
