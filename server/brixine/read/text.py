"""Printed text on a plan: what kind of label it is, and what it says.

Everything here is plain parsing. Nothing is guessed: a label we can't parse stays "other".
"""
from __future__ import annotations

import re

# ------------------------------------------------------------------ lengths
_Q = str.maketrans({"’": "'", "‘": "'", "′": "'", "”": '"', "“": '"', "″": '"', "×": "x", "X": "x", "*": "x"})
_FT_IN = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*'\s*-?\s*(?:(\d+(?:\.\d+)?)\s*(?:\"|''|in)?)?\s*$")
_FT_WORD = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*(?:ft|feet)\s*(?:(\d+(?:\.\d+)?)\s*(?:in|inch|inches|\"))?\s*$")
_METRIC = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m|mtr|mtrs|metres?|meters?)?\s*$")


def norm(text: str) -> str:
    return (text or "").translate(_Q).strip()


def parse_length(text: str, default_unit: str | None = None) -> tuple[float, str] | None:
    """'7000' -> (7000, 'mm' if default says so); '3.6 m' -> (3.6, 'm'); "12'6\"" -> (12.5, 'ft'). None if not a length."""
    t = norm(text).lower()
    m = _FT_IN.match(t) or _FT_WORD.match(t)
    if m:
        return float(m.group(1)) + float(m.group(2) or 0) / 12, "ft"
    m = _METRIC.match(t)
    if not m:
        return None
    v = float(m.group(1).replace(",", "."))
    u = m.group(2) or ""
    if u in ("mm",):
        return v, "mm"
    if u == "cm":
        return v * 10, "mm"
    if u:
        return v, "m"
    return (v, default_unit) if default_unit else (v, bare_unit(v, m.group(1)))


def bare_unit(v: float, raw: str) -> str:
    """A number printed without a unit: whole numbers of 300 or more are millimetres, small decimals metres.

    Returns '?' when it can't be told (the caller then asks or uses the plan's units).
    """
    if "." not in raw and "," not in raw and v >= 300:
        return "mm"
    if ("." in raw or "," in raw) and v < 60:
        return "m"
    return "?"


def to_mm(value: float, unit: str) -> float | None:
    return {"mm": value, "m": value * 1000, "ft": value * 304.8}.get(unit)


_SIZE = re.compile(r"^\s*(.+?)\s*x\s*(.+?)\s*$")


def parse_size(text: str) -> tuple[tuple[float, str], tuple[float, str]] | None:
    """Room size labels: '3.0 x 3.6', "10'x12'6\"", '3000X3600'. Both sides must parse in the same unit."""
    m = _SIZE.match(norm(text).lower())
    if not m:
        return None
    a, b = parse_length(m.group(1)), parse_length(m.group(2))
    if not a or not b:
        return None
    if a[1] == "?" or b[1] == "?":
        u = a[1] if a[1] != "?" else b[1]
        if u == "?":
            return None
        a, b = (a[0], u), (b[0], u)
    if a[1] != b[1]:
        return None
    return a, b


_AREA = re.compile(r"^\s*(?:area\s*[:=]?\s*)?(\d+(?:[.,]\d+)?)\s*(sq\.?\s*m(?:t|tr|trs)?\.?|sq\.?\s*mt\.?|sqm|m2|m²|"
                   r"sq\.?\s*ft\.?|sqft|ft2|ft²|s\.?f\.?)\s*$", re.I)


def parse_area(text: str) -> tuple[float, str] | None:
    m = _AREA.match(norm(text))
    if not m:
        return None
    v = float(m.group(1).replace(",", "."))
    u = m.group(2).lower().replace(" ", "").replace(".", "")
    return v, ("ft²" if "f" in u else "m²")


# ------------------------------------------------------------------ room names
# Printed name (letters only, lower case) -> (display name, alternatives, is a room?)
# Indian, UK and US drafting. The printed text is always kept as the name; these only
# supply a readable alternative and tell us when a label is an abbreviation (we then ask).
KNOWN = {
    "bedroom": "Bedroom", "bed": "Bedroom", "masterbedroom": "Master bedroom", "mbr": "Master bedroom",
    "mbed": "Master bedroom", "br": "Bedroom", "guestroom": "Guest room", "childrenroom": "Children's room",
    "kidsroom": "Children's room", "kitchen": "Kitchen", "kit": "Kitchen", "k": "Kitchen",
    "dirtykitchen": "Dirty kitchen", "wetkitchen": "Wet kitchen", "drykitchen": "Dry kitchen",
    "living": "Living", "livingroom": "Living", "livingarea": "Living", "lr": "Living", "liv": "Living",
    "drawingroom": "Drawing room", "drawing": "Drawing room", "hall": "Hall", "lounge": "Living", "family": "Family room",
    "familyroom": "Family room", "dining": "Dining", "din": "Dining", "dr": "Dining", "diningarea": "Dining",
    "toilet": "Toilet", "wc": "Toilet", "tlt": "Toilet", "tb": "Toilet and bath", "toiletbath": "Toilet and bath",
    "bath": "Bath", "bathroom": "Bathroom", "bth": "Bath", "ba": "Bath", "commontoilet": "Common toilet",
    "attachedtoilet": "Attached toilet", "powder": "Powder room", "pdr": "Powder room", "powderroom": "Powder room",
    "utility": "Utility", "ut": "Utility", "util": "Utility", "wash": "Wash area", "washarea": "Wash area",
    "pooja": "Pooja room", "puja": "Pooja room", "poojaroom": "Pooja room", "pujaroom": "Pooja room", "mandir": "Pooja room",
    "store": "Store", "st": "Store", "str": "Store", "storeroom": "Store", "dress": "Dressing", "dressing": "Dressing",
    "study": "Study", "office": "Office", "lobby": "Lobby", "lob": "Lobby", "foyer": "Foyer", "passage": "Passage",
    "pass": "Passage", "corridor": "Corridor", "balcony": "Balcony", "bal": "Balcony", "blc": "Balcony",
    "verandah": "Verandah", "veranda": "Verandah", "porch": "Porch", "sitout": "Sit-out", "terrace": "Terrace",
    "garage": "Garage", "parking": "Parking", "carparking": "Parking", "staircase": "Staircase", "stair": "Staircase",
    "stairs": "Staircase", "lift": "Lift", "ots": "Open to sky", "opentosky": "Open to sky", "duct": "Duct",
    "shaft": "Shaft", "servantroom": "Servant room", "maidroom": "Servant room", "laundry": "Laundry", "pantry": "Pantry",
}
# Short forms: the reading is a guess, so we ask the user to confirm.
ABBREVIATED = {"br", "k", "kit", "lr", "liv", "dr", "din", "tlt", "tb", "bth", "ba", "ut", "util", "st", "str", "pdr",
               "pass", "lob", "bal", "blc", "mbr", "mbed", "ots", "wc"}
# Spaces that are not rooms you live in (shafts, open-to-sky cut-outs).
NOT_ROOMS = {"ots", "opentosky", "duct", "shaft", "lift"}
_NUM_SUFFIX = re.compile(r"\s*[-#]?\s*(\d+|[ivx]+)\s*$", re.I)


def name_key(text: str) -> tuple[str, str]:
    """('bedroom', '3') for 'BEDROOM 3'; ('tb', '') for 'T&B'; ('ut', '') for 'U.T.'."""
    t = norm(text)
    suffix = ""
    m = _NUM_SUFFIX.search(t)
    if m and _NUM_SUFFIX.sub("", t).strip():
        suffix, t = m.group(1), _NUM_SUFFIX.sub("", t)
    return "".join(c for c in t.lower() if c.isalpha()), suffix


def tidy(text: str) -> str:
    """'BEDROOM 3' -> 'Bedroom 3', 'BATH' -> 'Bath'. Abbreviations (T&B, U.T., WC, OTS) are kept as printed."""
    t = " ".join(norm(text).split())
    if not t.isupper():
        return t
    key, _ = name_key(t)
    if key in ABBREVIATED or len(key) <= 3 or not all(c.isalpha() or c in " -/" or c.isdigit() for c in t):
        return t
    return t[:1].upper() + t[1:].lower()


def read_name(text: str) -> dict:
    """What a room label says. confidence < 0.7 means we should ask."""
    key, suffix = name_key(text)
    shown = tidy(text)
    if key in KNOWN:
        alt = KNOWN[key] + (f" {suffix}" if suffix else "")
        return {"name": shown, "alternatives": [alt] if alt.lower() != shown.lower() else [],
                "confidence": 0.6 if key in ABBREVIATED else 0.92, "is_room": key not in NOT_ROOMS, "known": True}
    for k, v in KNOWN.items():       # 'BEDROOM-1 (ATTACHED)' etc.: a known word inside a longer label
        if len(k) >= 5 and k in key:
            return {"name": shown, "alternatives": [], "confidence": 0.85, "is_room": True, "known": True}
    return {"name": shown, "alternatives": [], "confidence": 0.5, "is_room": True, "known": False}


# ------------------------------------------------------------------ classify
def classify(text: str) -> str:
    """room | dimension | size | area | other."""
    t = norm(text)
    if not t:
        return "other"
    if parse_area(t):
        return "area"
    if parse_size(t):
        return "size"
    if parse_length(t):
        return "dimension"
    key, _ = name_key(t)
    if key in KNOWN or any(len(k) >= 5 and k in key for k in KNOWN):
        return "room"
    letters = sum(c.isalpha() for c in t)
    if len(t.split()) > 3 or re.search(r"\b(all|dimensions?|scale|notes?|sheet|date|plan)\b", t, re.I):
        return "other"        # notes and title-block text, not a room name
    return "room" if letters >= 3 and letters >= 0.6 * len(t.replace(" ", "")) and len(t) <= 40 else "other"
