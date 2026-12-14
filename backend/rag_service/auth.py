"""Internal service-to-service authentication dependency for the RAG microservice."""

import hmac
from fastapi import Header, HTTPException, status
from . import config


def verify_rag_token(x_rag_token: str | None = Header(default=None, alias="X-RAG-Token")) -> None:
    """Require matching X-RAG-Token header when RAG_INTERNAL_TOKEN is configured."""
    expected = config.RAG_INTERNAL_TOKEN
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="RAG_INTERNAL_TOKEN is not configured in environment variables.",
        )
    if not x_rag_token or not hmac.compare_digest(x_rag_token.strip(), expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-RAG-Token header.",
        )
