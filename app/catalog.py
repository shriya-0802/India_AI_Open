"""Customer-facing D2C product catalog across Dellivery partner brands."""

from __future__ import annotations

from typing import Any

PRODUCTS: list[dict[str, Any]] = [
    {
        "id": "PROD-BOAT-141",
        "sku": "BOAT-AIR141",
        "name": "boAt Airdopes 141 ANC",
        "brand": "boAt",
        "brand_color": "#1C1C1C",
        "category": "Audio & Tech",
        "price_inr": 1299,
        "mrp_inr": 2490,
        "rating": "4.8",
        "eta_label": "Tomorrow · Free Delivery",
        "badge": "Bestseller",
        "tagline": "32dB Active Noise Cancellation · 42H playback",
        "icon_kind": "earbuds",
        "image_url": "/static/images/prod-boat-audio.jpg",
        "image_bg": "#f6f7fa",
    },
    {
        "id": "PROD-BOAT-WATCH",
        "sku": "BOAT-WAVE-CALL",
        "name": "boAt Wave Call 2 Plus",
        "brand": "boAt",
        "brand_color": "#1C1C1C",
        "category": "Audio & Tech",
        "price_inr": 1499,
        "mrp_inr": 2999,
        "rating": "4.7",
        "eta_label": "Tomorrow · Free Delivery",
        "badge": "Fast Dispatch",
        "tagline": "1.83\" HD AMOLED · Bluetooth Calling",
        "icon_kind": "watch",
        "image_url": "/static/images/prod-boat-audio.jpg",
        "image_bg": "#f6f7fa",
    },
    {
        "id": "PROD-ME-VITC",
        "sku": "ME-VITC-30",
        "name": "Mamaearth Vitamin C Glow Serum",
        "brand": "Mamaearth",
        "brand_color": "#2E7D32",
        "category": "Personal Care",
        "price_inr": 549,
        "mrp_inr": 699,
        "rating": "4.8",
        "eta_label": "Next Day · Sealed Pack",
        "badge": "Daily Glow",
        "tagline": "With Turmeric & Niacinamide · 30ml Dermat Tested",
        "icon_kind": "serum",
        "image_url": "/static/images/prod-mamaearth-care.jpg",
        "image_bg": "#faf7f0",
    },
    {
        "id": "PROD-ME-ONION",
        "sku": "ME-ONION-250",
        "name": "Mamaearth Onion Hair Fall Control Kit",
        "brand": "Mamaearth",
        "brand_color": "#2E7D32",
        "category": "Personal Care",
        "price_inr": 699,
        "mrp_inr": 849,
        "rating": "4.6",
        "eta_label": "Tomorrow · Free Delivery",
        "badge": "Value Pack",
        "tagline": "Onion Oil + Plant Keratin Shampoo Duo",
        "icon_kind": "bottle",
        "image_url": "/static/images/prod-mamaearth-care.jpg",
        "image_bg": "#faf7f0",
    },
    {
        "id": "PROD-BWK-TEE",
        "sku": "BWK-OVR-TEE",
        "name": "Bewakoof Heavyweight Oversized Tee",
        "brand": "Bewakoof",
        "brand_color": "#2563EB",
        "category": "Apparel",
        "price_inr": 799,
        "mrp_inr": 1299,
        "rating": "4.7",
        "eta_label": "Tomorrow · Easy Exchange",
        "badge": "100% Cotton",
        "tagline": "240 GSM Combed Cotton · Graphic Jet Black",
        "icon_kind": "shirt",
        "image_url": "/static/images/prod-bewakoof-apparel.jpg",
        "image_bg": "#f4f6fa",
    },
    {
        "id": "PROD-BWK-CARGO",
        "sku": "BWK-CRG-JOG",
        "name": "Bewakoof Utility Cargo Joggers",
        "brand": "Bewakoof",
        "brand_color": "#2563EB",
        "category": "Apparel",
        "price_inr": 1199,
        "mrp_inr": 1899,
        "rating": "4.6",
        "eta_label": "Tomorrow · Free Delivery",
        "badge": "Street Fit",
        "tagline": "6-Pocket Twill Stretch · Olive Smoke",
        "icon_kind": "pants",
        "image_url": "/static/images/prod-bewakoof-apparel.jpg",
        "image_bg": "#f4f6fa",
    },
    {
        "id": "PROD-WKF-PILLOW",
        "sku": "WKF-ORTHO-PIL",
        "name": "Wakefit Memory Foam Ortho Pillow",
        "brand": "Wakefit",
        "brand_color": "#6D28D9",
        "category": "Home & Sleep",
        "price_inr": 1099,
        "mrp_inr": 1699,
        "rating": "4.9",
        "eta_label": "24–48 Hrs · Safe Seal",
        "badge": "Top Rated",
        "tagline": "Ergonomic Neck Support · Breathable Knit Cover",
        "icon_kind": "pillow",
        "image_url": "/static/images/prod-wakefit-sleep.jpg",
        "image_bg": "#f7f6fc",
    },
    {
        "id": "PROD-WKF-PROTECT",
        "sku": "WKF-MATT-PRO",
        "name": "Wakefit Waterproof Mattress Protector",
        "brand": "Wakefit",
        "brand_color": "#6D28D9",
        "category": "Home & Sleep",
        "price_inr": 899,
        "mrp_inr": 1399,
        "rating": "4.8",
        "eta_label": "24–48 Hrs · Safe Seal",
        "badge": "Queen Fit",
        "tagline": "Hypoallergenic Bamboo Terry Surface",
        "icon_kind": "home",
        "image_url": "/static/images/prod-wakefit-sleep.jpg",
        "image_bg": "#f7f6fc",
    },
    {
        "id": "PROD-SUGAR-LIP",
        "sku": "SUG-MATTE-09",
        "name": "SUGAR Matte Attack Liquid Lipstick",
        "brand": "Sugar Cosmetics",
        "brand_color": "#BE185D",
        "category": "Beauty",
        "price_inr": 649,
        "mrp_inr": 799,
        "rating": "4.8",
        "eta_label": "Tomorrow · Free Delivery",
        "badge": "Smudge-Proof",
        "tagline": "12H Transferproof Velvety Matte · Crimson Vibe",
        "icon_kind": "beauty",
        "image_url": "/static/images/prod-sugar-beauty.jpg",
        "image_bg": "#fcf7f9",
    },
    {
        "id": "PROD-SUGAR-KAJAL",
        "sku": "SUG-KOHL-BLK",
        "name": "SUGAR Kohl of Honour Intense Kajal",
        "brand": "Sugar Cosmetics",
        "brand_color": "#BE185D",
        "category": "Beauty",
        "price_inr": 399,
        "mrp_inr": 499,
        "rating": "4.7",
        "eta_label": "Tomorrow · Free Delivery",
        "badge": "Waterproof",
        "tagline": "Ultra-Black Creamy Twist Pencil",
        "icon_kind": "beauty",
        "image_url": "/static/images/prod-sugar-beauty.jpg",
        "image_bg": "#fcf7f9",
    },
]

CATALOG_BY_ID: dict[str, dict[str, Any]] = {p["id"]: p for p in PRODUCTS}


def list_catalog(*, category: str | None = None, query: str | None = None) -> list[dict[str, Any]]:
    """Return customer-safe product catalog filtered by category or search query."""
    cat = (category or "").strip().lower()
    q = (query or "").strip().lower()
    out: list[dict[str, Any]] = []
    for prod in PRODUCTS:
        if cat and cat != "all" and prod["category"].lower() != cat:
            continue
        if q and not any(q in str(prod.get(f) or "").lower() for f in ("name", "brand", "category", "tagline")):
            continue
        item = dict(prod)
        mrp = float(item.get("mrp_inr") or 0)
        price = float(item.get("price_inr") or 0)
        item["discount_pct"] = round(((mrp - price) / mrp) * 100) if mrp > price > 0 else 0
        item["description"] = item.get("tagline", "")
        item["highlights"] = [item.get("category", ""), item.get("eta_label", "")]
        out.append(item)
    return out


def list_categories() -> list[str]:
    seen: list[str] = []
    for prod in PRODUCTS:
        if prod["category"] not in seen:
            seen.append(prod["category"])
    return seen
