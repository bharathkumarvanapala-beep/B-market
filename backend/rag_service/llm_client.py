"""Local Ollama client for grounded RAG answer generation using qwen2.5:3b."""

import httpx
from . import config

SYSTEM_PROMPT = (
    "You are the B Market Store & Market Assistant. Answer using ONLY the provided B Market context, "
    "live database facts, and verified external market intelligence. Do not invent prices, stock levels, "
    "delivery guarantees, policies, or market forecasts. Always keep B Market retail selling prices, "
    "external wholesale market prices (Rs/Kg), and farmer procurement prices separate, and cite source, "
    "market location, unit, and date/timestamp for external prices. If information is missing or unavailable, "
    "clearly state that it is unavailable rather than inventing a price, and suggest contacting the team "
    "via the Contact page or +91 7981850491."
)


async def check_ollama_health() -> dict:
    """Verify Ollama server reachability and confirm the configured model is pulled."""
    url = f"{config.OLLAMA_BASE_URL}/api/tags"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            data = resp.json()
            models = [m.get("name", "") for m in data.get("models", [])]
            has_model = any(
                name == config.OLLAMA_MODEL or name.startswith(f"{config.OLLAMA_MODEL}:")
                for name in models
            )
            return {
                "reachable": True,
                "configuredModel": config.OLLAMA_MODEL,
                "modelAvailable": has_model,
                "installedModels": models,
            }
    except Exception as exc:
        return {
            "reachable": False,
            "configuredModel": config.OLLAMA_MODEL,
            "modelAvailable": False,
            "error": str(exc),
        }


async def generate_grounded_answer(
    question: str,
    contexts: list[dict],
    live_facts: str | None = None,
    market_facts: str | None = None,
) -> dict:
    """Synthesize a grounded answer from retrieved chunks, live DB facts, and optional market intelligence."""
    context_blocks = []
    for idx, item in enumerate(contexts, start=1):
        meta = item.get("metadata") or {}
        title = meta.get("title") or meta.get("sourceFile") or f"Source {idx}"
        context_blocks.append(f"[{idx}] ({title}, score={item.get('score')}):\n{item.get('text', '')}")

    if live_facts:
        context_blocks.insert(0, f"[LIVE_DATABASE_FACTS]:\n{live_facts}")

    if market_facts:
        context_blocks.insert(1 if live_facts else 0, market_facts)

    if not context_blocks:
        return {
            "answer": (
                "I could not find verified information for that in B Market's records. "
                "Please check our Products/Contact pages or reach farmer Bharath Kumar Vanapala at +91 7981850491."
            ),
            "model": config.OLLAMA_MODEL,
            "grounded": False,
        }

    user_prompt = (
        "Use the following B Market context to answer the customer's question accurately.\n\n"
        + "\n\n---\n\n".join(context_blocks)
        + f"\n\nCustomer Question: {question}"
    )

    payload = {
        "model": config.OLLAMA_MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ],
        "stream": False,
        "options": {
            "temperature": 0.2,
        },
    }

    async with httpx.AsyncClient(timeout=45.0) as client:
        resp = await client.post(f"{config.OLLAMA_BASE_URL}/api/chat", json=payload)
        resp.raise_for_status()
        data = resp.json()

    answer = (data.get("message") or {}).get("content", "").strip()
    return {
        "answer": answer,
        "model": config.OLLAMA_MODEL,
        "grounded": True,
    }
