"""Sentence Transformers embedding wrapper with lazy model initialization."""

from threading import Lock
from typing import Sequence
from sentence_transformers import SentenceTransformer
from . import config

_model_lock = Lock()
_model_instance: SentenceTransformer | None = None


def get_embedding_model() -> SentenceTransformer:
    """Load the configured SentenceTransformer model once and cache it in memory."""
    global _model_instance
    if _model_instance is None:
        with _model_lock:
            if _model_instance is None:
                _model_instance = SentenceTransformer(config.EMBEDDING_MODEL_NAME)
    return _model_instance


def embed_texts(texts: Sequence[str]) -> list[list[float]]:
    """Generate normalized float embeddings for a batch of text chunks."""
    if not texts:
        return []
    model = get_embedding_model()
    vectors = model.encode(list(texts), normalize_embeddings=True)
    return vectors.tolist()


def embed_query(query: str) -> list[float]:
    """Generate a normalized float embedding for a single search query."""
    model = get_embedding_model()
    vector = model.encode(query, normalize_embeddings=True)
    return vector.tolist()


def get_embedding_status() -> dict:
    """Return non-sensitive metadata about the embedding model state."""
    return {
        "model": config.EMBEDDING_MODEL_NAME,
        "loaded": _model_instance is not None,
        "dimension": _model_instance.get_sentence_embedding_dimension()
        if _model_instance is not None
        else None,
    }
