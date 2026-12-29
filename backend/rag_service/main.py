"""FastAPI entrypoint for B Market's internal RAG microservice."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any
from fastapi import Depends, FastAPI, HTTPException, status
from pydantic import BaseModel, Field

from . import auth, config, embeddings, ingestion, llm_client, security, vector_store


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize persistent ChromaDB storage on startup without blocking boot."""
    vector_store.get_collection()
    yield


app = FastAPI(
    title="B Market Internal RAG Service",
    version="0.2.0",
    description="Internal RAG extraction, ChromaDB storage, and local Ollama synthesis.",
    lifespan=lifespan,
)


class CustomDocumentInput(BaseModel):
    docId: str = Field(..., min_length=2, max_length=128)
    title: str = Field(..., min_length=2, max_length=200)
    text: str = Field(..., min_length=10, max_length=50000)
    pageUrl: str = Field(default="/index.html", max_length=300)
    docType: str = Field(default="faq", max_length=40)
    category: str = Field(default="general", max_length=60)


class IngestRequest(BaseModel):
    includePages: bool = True
    includePolicies: bool = True
    staticProducts: list[dict[str, Any]] = Field(default_factory=list, max_length=300)
    urls: list[str] = Field(default_factory=list, max_length=25)
    documents: list[CustomDocumentInput] = Field(default_factory=list, max_length=50)
    force: bool = False


class UpdateDocumentRequest(BaseModel):
    title: str = Field(..., min_length=2, max_length=200)
    text: str = Field(..., min_length=10, max_length=50000)
    pageUrl: str = Field(default="/index.html", max_length=300)
    docType: str = Field(default="faq", max_length=40)
    category: str = Field(default="general", max_length=60)
    force: bool = False


class QueryRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=1000)
    top_k: int = Field(default=5, ge=1, le=20)
    min_score: float | None = Field(default=None, ge=0.0, le=1.0)
    live_facts: str | None = Field(default=None, max_length=4000)
    market_facts: str | None = Field(default=None, max_length=6000)


@app.get("/health")
async def health():
    """Public health diagnostics for RAG service, ChromaDB, embeddings, and Ollama."""
    store = vector_store.get_store_stats()
    embed = embeddings.get_embedding_status()
    ollama = await llm_client.check_ollama_health()
    return {
        "ok": True,
        "service": "B Market Internal RAG Service",
        "port": config.RAG_PORT,
        "authConfigured": bool(config.RAG_INTERNAL_TOKEN),
        "chroma": store,
        "embeddings": embed,
        "ollama": ollama,
    }


@app.get("/stats", dependencies=[Depends(auth.verify_rag_token)])
async def stats():
    """Authenticated store & model statistics."""
    return {
        "success": True,
        "chroma": vector_store.get_store_stats(),
        "embeddings": embeddings.get_embedding_status(),
    }


@app.get("/documents", dependencies=[Depends(auth.verify_rag_token)])
async def get_documents():
    """List all indexed documents and metadata in ChromaDB."""
    docs = vector_store.list_documents()
    return {
        "success": True,
        "documentCount": len(docs),
        "documents": docs,
    }


@app.post("/ingest", dependencies=[Depends(auth.verify_rag_token)])
async def ingest(payload: IngestRequest):
    """Extract, clean, chunk, deduplicate, embed, and store B Market content in ChromaDB."""
    results: list[dict[str, Any]] = []

    if payload.includePages:
        results.extend(ingestion.ingest_workspace_pages(force=payload.force))

    if payload.includePolicies:
        results.extend(ingestion.ingest_builtin_policies(force=payload.force))

    if payload.staticProducts:
        results.extend(ingestion.ingest_static_product_docs(payload.staticProducts, force=payload.force))

    if payload.urls:
        results.extend(await ingestion.ingest_approved_urls(payload.urls, force=payload.force))

    for doc in payload.documents:
        safe_id = security.validate_doc_id(doc.docId)
        results.append(
            vector_store.upsert_document(
                doc_id=safe_id,
                title=doc.title,
                text=doc.text,
                page_url=doc.pageUrl,
                doc_type=doc.docType,
                category=doc.category,
                force=payload.force,
            )
        )

    summary = {
        "indexed": sum(1 for r in results if r.get("status") == "indexed"),
        "updated": sum(1 for r in results if r.get("status") == "updated"),
        "skippedDuplicate": sum(1 for r in results if r.get("status") == "skipped_duplicate"),
        "other": sum(
            1
            for r in results
            if r.get("status") not in ("indexed", "updated", "skipped_duplicate")
        ),
    }

    return {
        "success": True,
        "summary": summary,
        "store": vector_store.get_store_stats(),
        "results": results,
    }


@app.put("/documents/{doc_id:path}", dependencies=[Depends(auth.verify_rag_token)])
async def update_document(doc_id: str, payload: UpdateDocumentRequest):
    """Update a specific indexed document by docId (skips if hash unchanged unless force=True)."""
    safe_id = security.validate_doc_id(doc_id)
    outcome = vector_store.upsert_document(
        doc_id=safe_id,
        title=payload.title,
        text=payload.text,
        page_url=payload.pageUrl,
        doc_type=payload.docType,
        category=payload.category,
        force=payload.force,
    )
    return {
        "success": True,
        "result": outcome,
        "store": vector_store.get_store_stats(),
    }


@app.delete("/documents/{doc_id:path}", dependencies=[Depends(auth.verify_rag_token)])
async def delete_document(doc_id: str):
    """Delete all chunks for a given docId from persistent ChromaDB."""
    safe_id = security.validate_doc_id(doc_id)
    deleted_count = vector_store.delete_document_chunks(safe_id)
    if deleted_count == 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Document '{safe_id}' not found in vector store.",
        )
    return {
        "success": True,
        "docId": safe_id,
        "deletedChunks": deleted_count,
        "store": vector_store.get_store_stats(),
    }


@app.post("/search", dependencies=[Depends(auth.verify_rag_token)])
async def semantic_search(payload: QueryRequest):
    """Embed query and retrieve relevance-filtered ChromaDB chunks."""
    query_vec = embeddings.embed_query(payload.question)
    matches = vector_store.query_similar(
        query_embedding=query_vec,
        top_k=payload.top_k,
        min_score=payload.min_score,
    )
    return {
        "success": True,
        "question": payload.question,
        "count": len(matches),
        "matches": matches,
    }


@app.post("/generate", dependencies=[Depends(auth.verify_rag_token)])
async def generate(payload: QueryRequest):
    """Retrieve matching chunks and generate a grounded local answer via Ollama."""
    query_vec = embeddings.embed_query(payload.question)
    matches = vector_store.query_similar(
        query_embedding=query_vec,
        top_k=payload.top_k,
        min_score=payload.min_score,
    )
    try:
        result = await llm_client.generate_grounded_answer(
            question=payload.question,
            contexts=matches,
            live_facts=payload.live_facts,
            market_facts=payload.market_facts,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Ollama generation failed: {exc}") from exc

    return {
        "success": True,
        "question": payload.question,
        "answer": result["answer"],
        "model": result["model"],
        "grounded": result["grounded"],
        "sources": [
            {
                "title": (m.get("metadata") or {}).get("title", "B Market Record"),
                "pageUrl": (m.get("metadata") or {}).get("pageUrl", ""),
                "docId": (m.get("metadata") or {}).get("docId", ""),
                "score": m.get("score"),
                "snippet": m.get("text", "")[:240],
            }
            for m in matches
        ],
    }
