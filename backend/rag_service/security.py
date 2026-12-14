"""Security validators to prevent SSRF and arbitrary URL/path ingestion."""

from __future__ import annotations

import ipaddress
import re
from pathlib import Path
from urllib.parse import urlparse
from fastapi import HTTPException, status

from . import config

_DOC_ID_RE = re.compile(r"^[a-zA-Z0-9:._-]{2,128}$")


def validate_doc_id(doc_id: str) -> str:
    """Ensure document IDs are safe, deterministic, and contain no path tricks."""
    cleaned = (doc_id or "").strip()
    if not _DOC_ID_RE.match(cleaned) or ".." in cleaned:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid docId format. Use 2-128 alphanumeric, ':', '.', '_', or '-' characters.",
        )
    return cleaned


def validate_bmarket_url(raw_url: str) -> str:
    """Strictly allow only approved B Market hosts/schemes to block SSRF."""
    url = (raw_url or "").strip()
    if not url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="URL cannot be empty.",
        )

    parsed = urlparse(url)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Blocked URL scheme '{scheme}'. Only http and https are allowed.",
        )

    if parsed.username or parsed.password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="URLs with embedded credentials are not permitted.",
        )

    hostname = (parsed.hostname or "").lower()
    if not hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="URL must include a valid hostname.",
        )

    # Allow only explicitly approved B Market domains/hosts
    if hostname not in config.APPROVED_BMARKET_HOSTS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"URL host '{hostname}' is not in the approved B Market domain list.",
        )

    # Extra safeguard: if hostname is an IP, allow ONLY 127.0.0.1 with local B Market ports
    try:
        ip_obj = ipaddress.ip_address(hostname)
        if not ip_obj.is_loopback or parsed.port not in (5000, 5001, 5500, 8080):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Direct IP fetching is restricted to approved local B Market ports only.",
            )
    except ValueError:
        # Public approved domain name (e.g. bmrket.netlify.app) or localhost
        if hostname == "localhost" and parsed.port not in (None, 5000, 5001, 5500, 8080):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Localhost fetching is restricted to approved B Market ports.",
            )

    return url


def resolve_safe_workspace_file(rel_path: str) -> Path:
    """Resolve a workspace-relative path and confirm it remains inside PROJECT_ROOT."""
    root = config.PROJECT_ROOT.resolve()
    target = (root / rel_path).resolve()
    if not target.is_relative_to(root):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Path traversal outside B Market project root is blocked.",
        )
    return target
