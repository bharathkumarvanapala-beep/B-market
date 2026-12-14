"""HTML/text extraction, normalization, content hashing, and chunking."""

from __future__ import annotations

import hashlib
import re
from bs4 import BeautifulSoup
from . import config

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_MULTI_SPACE_RE = re.compile(r"[ \t]+")
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")


def normalize_text(text: str) -> str:
    """Clean control characters, excess spaces, and blank lines."""
    if not text:
        return ""
    cleaned = _CONTROL_CHARS_RE.sub("", text).replace("\r\n", "\n").replace("\r", "\n")
    lines = [_MULTI_SPACE_RE.sub(" ", line).strip() for line in cleaned.split("\n")]
    joined = "\n".join(line for line in lines if line)
    return _MULTI_NEWLINE_RE.sub("\n\n", joined).strip()


def compute_content_hash(title: str, text: str) -> str:
    """Return a deterministic SHA-256 hash used for duplicate detection."""
    payload = f"{normalize_text(title)}\n{normalize_text(text)}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def extract_html_document(html: str, fallback_title: str = "B Market Page") -> tuple[str, str]:
    """Extract clean readable title and body text from an HTML page."""
    soup = BeautifulSoup(html, "html.parser")

    title_tag = soup.find("title")
    title = normalize_text(title_tag.get_text(" ", strip=True)) if title_tag else fallback_title
    if not title:
        title = fallback_title

    # Remove non-content elements and repetitive nav/footer chrome
    for tag in soup(["script", "style", "noscript", "svg", "template", "iframe", "nav", "footer"]):
        tag.decompose()

    # Preserve meaningful section blocks with line breaks
    block_tags = ("h1", "h2", "h3", "h4", "p", "li", "tr", "label", "button", "blockquote")
    extracted_parts: list[str] = []
    seen_lines: set[str] = set()

    for elem in soup.find_all(block_tags):
        # Skip nested block tags already captured by an outer block only when identical
        line = normalize_text(elem.get_text(" ", strip=True))
        if not line or len(line) < 2:
            continue
        if line in seen_lines:
            continue
        seen_lines.add(line)
        if elem.name in ("h1", "h2", "h3", "h4"):
            extracted_parts.append(f"\n## {line}")
        else:
            extracted_parts.append(line)

    body_text = normalize_text("\n".join(extracted_parts))
    if not body_text:
        body_text = normalize_text(soup.get_text("\n", strip=True))

    return title, body_text


def chunk_text(
    text: str,
    max_chars: int | None = None,
    overlap: int | None = None,
) -> list[str]:
    """Split normalized text into overlapping chunks along paragraph/sentence boundaries."""
    cleaned = normalize_text(text)
    if not cleaned:
        return []

    limit = max_chars or config.CHUNK_SIZE
    step_overlap = min(overlap if overlap is not None else config.CHUNK_OVERLAP, max(0, limit // 3))

    if len(cleaned) <= limit:
        return [cleaned]

    chunks: list[str] = []
    start = 0
    total_len = len(cleaned)

    while start < total_len:
        end = min(total_len, start + limit)
        if end < total_len:
            # Prefer breaking on newline, sentence end, or space inside the second half
            min_break = start + (limit // 2)
            break_pos = -1
            for sep in ("\n\n", "\n", ". ", "? ", "! ", " "):
                candidate = cleaned.rfind(sep, min_break, end)
                if candidate > break_pos:
                    break_pos = candidate + len(sep)
            if break_pos > start:
                end = break_pos

        piece = cleaned[start:end].strip()
        if piece:
            chunks.append(piece)

        if end >= total_len:
            break
        next_start = end - step_overlap
        start = next_start if next_start > start else end

    return chunks
