import httpx
from backend.rag_service import config

headers = {"X-RAG-Token": config.RAG_INTERNAL_TOKEN}
search_queries = [
    "Where is B Market farmer hub located and what are the operating hours?",
    "What payment methods does B Market accept and how long does delivery take?",
    "Does B Market have Amazon or Flipkart auxiliary products?",
    "Does B Market sell quantum computers or smartphones?",
]

with httpx.Client(timeout=60.0) as client:
    print("=== 1. DIRECT CHROMADB SEMANTIC RETRIEVAL (127.0.0.1:8001/search) ===")
    for q in search_queries:
        r = client.post(
            f"http://127.0.0.1:{config.RAG_PORT}/search",
            headers=headers,
            json={"question": q, "top_k": 3},
        )
        d = r.json()
        print(f"\nQUERY: {q}")
        print(f"RETRIEVED COUNT: {d.get('count')}")
        for i, m in enumerate(d.get("matches", []), 1):
            meta = m.get("metadata", {})
            snippet = m.get("text", "").replace("\n", " ")[:140]
            print(
                f"  [{i}] score={m.get('score')} | docId={meta.get('docId')} | pageUrl={meta.get('pageUrl')} | snippet={snippet}..."
            )

    print("\n=== 2. END-TO-END EXPRESS + RAG + LIVE MONGODB (127.0.0.1:5001/api/rag/ask) ===")
    ask_queries = [
        "Where is B Market farmer hub located and what are the operating hours?",
        "What is the current price and stock of Organic Sweet Mangoes and Araku coffee?",
        "What payment methods does B Market accept and how long does delivery take?",
        "Does B Market sell quantum computers or smartphones?",
    ]
    for q in ask_queries:
        r = client.post("http://127.0.0.1:5001/api/rag/ask", json={"question": q})
        d = r.json()
        print(f"\nASK: {q}")
        print(f"STATUS: {r.status_code} | MODE: {d.get('mode')} | GROUNDED: {d.get('grounded')}")
        print(f"ANSWER: {d.get('answer')}")
        print("SOURCES:", [(s.get("docId"), s.get("pageUrl"), s.get("score")) for s in d.get("sources", [])])
        live_p = (d.get("liveData") or {}).get("products") or []
        if live_p:
            print("LIVE_DB_PRODUCTS:", [(p.get("name"), p.get("price"), p.get("stock"), p.get("dataSource")) for p in live_p[:3]])
