"""Persistent ChromaDB vector store management with duplicate detection, updates, and deletions."""

from __future__ import annotations

from datetime import datetime, timezone
from threading import Lock
from typing import Any
import chromadb

from . import chunker, config, embeddings

_client_lock = Lock()
_chroma_client: Any = None


def get_chroma_client() -> Any:
    """Return a singleton persistent ChromaDB client."""
    global _chroma_client
    if _chroma_client is None:
        with _client_lock:
            if _chroma_client is None:
                config.CHROMA_PERSIST_DIR.mkdir(parents=True, exist_ok=True)
                _chroma_client = chromadb.PersistentClient(
                    path=str(config.CHROMA_PERSIST_DIR)
                )
    return _chroma_client


def get_collection():
    """Return or create the cosine-similarity B Market knowledge collection."""
    client = get_chroma_client()
    return client.get_or_create_collection(
        name=config.CHROMA_COLLECTION_NAME,
        metadata={"hnsw:space": "cosine"},
    )


def get_document_hash(doc_id: str) -> str | None:
    """Return the stored contentHash for an indexed docId, or None if not indexed."""
    collection = get_collection()
    if collection.count() == 0:
        return None
    existing = collection.get(where={"docId": doc_id}, limit=1, include=["metadatas"])
    metas = existing.get("metadatas") or []
    if metas and isinstance(metas[0], dict):
        return metas[0].get("contentHash")
    return None


def upsert_chunks(
    ids: list[str],
    documents: list[str],
    embeddings_list: list[list[float]],
    metadatas: list[dict[str, Any]],
) -> int:
    """Upsert embedded text chunks into ChromaDB and return the upserted count."""
    if not ids:
        return 0
    collection = get_collection()
    collection.upsert(
        ids=ids,
        documents=documents,
        embeddings=embeddings_list,
        metadatas=metadatas,
    )
    return len(ids)


def delete_document_chunks(doc_id: str) -> int:
    """Remove all indexed chunks associated with a given docId and return deleted count."""
    collection = get_collection()
    if collection.count() == 0:
        return 0
    existing = collection.get(where={"docId": doc_id}, include=[])
    ids = existing.get("ids") or []
    if not ids:
        return 0
    collection.delete(ids=ids)
    return len(ids)


def upsert_document(
    doc_id: str,
    title: str,
    text: str,
    page_url: str,
    doc_type: str = "webpage",
    category: str = "general",
    force: bool = False,
) -> dict[str, Any]:
    """Normalize, chunk, deduplicate by SHA-256 hash, embed, and store a document."""
    clean_title = chunker.normalize_text(title) or doc_id
    clean_text = chunker.normalize_text(text)
    if not clean_text:
        return {
            "docId": doc_id,
            "status": "skipped_empty",
            "chunkCount": 0,
        }

    content_hash = chunker.compute_content_hash(clean_title, clean_text)
    existing_hash = get_document_hash(doc_id)

    if not force and existing_hash == content_hash:
        return {
            "docId": doc_id,
            "title": clean_title,
            "status": "skipped_duplicate",
            "contentHash": content_hash,
            "chunkCount": 0,
        }

    # Delete stale chunks before writing updated chunks so shrinking docs leave no orphans
    deleted_old = delete_document_chunks(doc_id)

    chunks = chunker.chunk_text(clean_text)
    if not chunks:
        return {
            "docId": doc_id,
            "status": "skipped_empty",
            "chunkCount": 0,
        }

    ingested_at = datetime.now(timezone.utc).isoformat()
    prefixed_chunks = [f"{clean_title}\n\n{chunk}" for chunk in chunks]
    vectors = embeddings.embed_texts(prefixed_chunks)

    ids = [f"{doc_id}::chunk::{idx}" for idx in range(len(chunks))]
    metadatas = [
        {
            "docId": doc_id,
            "title": clean_title,
            "pageUrl": page_url,
            "sourceFile": page_url,
            "docType": doc_type,
            "category": category,
            "chunkIndex": idx,
            "totalChunks": len(chunks),
            "contentHash": content_hash,
            "ingestedAt": ingested_at,
        }
        for idx in range(len(chunks))
    ]

    upsert_chunks(ids, prefixed_chunks, vectors, metadatas)

    return {
        "docId": doc_id,
        "title": clean_title,
        "pageUrl": page_url,
        "status": "updated" if deleted_old > 0 else "indexed",
        "deletedOldChunks": deleted_old,
        "chunkCount": len(chunks),
        "contentHash": content_hash,
        "ingestedAt": ingested_at,
    }


def list_documents() -> list[dict[str, Any]]:
    """Return a summary list of all indexed documents grouped by docId."""
    collection = get_collection()
    total = collection.count()
    if total == 0:
        return []

    rows = collection.get(include=["metadatas"])
    grouped: dict[str, dict[str, Any]] = {}

    for meta in rows.get("metadatas") or []:
        if not isinstance(meta, dict):
            continue
        doc_id = meta.get("docId") or "unknown"
        if doc_id not in grouped:
            grouped[doc_id] = {
                "docId": doc_id,
                "title": meta.get("title", doc_id),
                "pageUrl": meta.get("pageUrl", ""),
                "docType": meta.get("docType", "document"),
                "category": meta.get("category", "general"),
                "contentHash": meta.get("contentHash", ""),
                "ingestedAt": meta.get("ingestedAt", ""),
                "chunkCount": 0,
            }
        grouped[doc_id]["chunkCount"] += 1

    return sorted(grouped.values(), key=lambda d: d["docId"])


def query_similar(
    query_embedding: list[float],
    top_k: int = 5,
    min_score: float | None = None,
) -> list[dict[str, Any]]:
    """Query ChromaDB and filter results below the cosine similarity threshold."""
    collection = get_collection()
    total = collection.count()
    if total == 0:
        return []

    threshold = config.RAG_MIN_RELEVANCE_SCORE if min_score is None else min_score
    results = collection.query(
        query_embeddings=[query_embedding],
        n_results=min(top_k, total),
        include=["documents", "metadatas", "distances"],
    )

    docs = (results.get("documents") or [[]])[0]
    metas = (results.get("metadatas") or [[]])[0]
    dists = (results.get("distances") or [[]])[0]

    matches: list[dict[str, Any]] = []
    for doc, meta, dist in zip(docs, metas, dists):
        similarity = round(max(0.0, 1.0 - float(dist)), 4)
        if similarity >= threshold:
            matches.append(
                {
                    "text": doc,
                    "metadata": meta or {},
                    "score": similarity,
                }
            )
    return matches


def get_store_stats() -> dict[str, Any]:
    """Return persistent ChromaDB collection diagnostics."""
    collection = get_collection()
    docs = list_documents()
    return {
        "collection": config.CHROMA_COLLECTION_NAME,
        "persistDir": str(config.CHROMA_PERSIST_DIR),
        "chunkCount": collection.count(),
        "documentCount": len(docs),
    }
