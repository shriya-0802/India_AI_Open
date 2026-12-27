"""Multilingual NLU, script detection, and structured slot/address/pincode extraction (EN, HI, Hinglish, TA)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
import re
from typing import Any

TAMIL_CHAR_RE = re.compile(r"[\u0B80-\u0BFF]")
DEVANAGARI_CHAR_RE = re.compile(r"[\u0900-\u097F]")
ALPHA_CHAR_RE = re.compile(r"[A-Za-z]")

HINGLISH_WORDS = {
    "haan", "han", "nahi", "nhi", "kal", "parso", "parson", "aaj",
    "subah", "dopahar", "dopaher", "shaam", "sham", "raat",
    "theek", "thik", "sahi", "hai", "hain", "karo", "kijiye", "karde", "kardo",
    "bhej", "bhejo", "bhejna", "ghar", "pata", "galat", "chahiye", "chahie", "chahye",
    "mat", "kyun", "kyu", "bekaar", "bekar", "pagal", "dimaag", "dimag",
    "paas", "samne", "saamne", "peeche", "mein", "hoon", "hu", "tha", "the",
    "jao", "aao", "bhaiya", "behen", "lunga", "longa", "toh", "phir",
    "pehle", "abhi", "karta", "karti", "sakta", "sakti", "kya", "band",
    "wapas", "radd", "chhoot", "accha", "acha", "batao", "kaun", "jeeta",
    "paisa", "paise", "naqad", "nakad", "maine", "mera", "meri", "mere",
    "khao", "baar", "lekin", "aur", "se", "pe", "ko", "ki", "ka", "ke",
}

ABUSE_PATTERNS = [
    re.compile(r"\b(?:useless|idiot|idiots|stupid|moron|fool|scam|scammer|fraud|pathetic|trash|garbage|shut\s+up|go\s+to\s+hell|worst\s+company|fuck|shit|bastard|bloody|liar|nonsense)\b", re.IGNORECASE),
    re.compile(r"\b(?:pagal|bekaar|bekar|bakwas|bakwaas|faltu|ghatiya|gadha|ullu|harami|kamina|chor|lutera|dimaag\s+mat\s+khao|dimag\s+mat\s+khao|pareshan\s+mat|baar\s+baar\s+message)\b", re.IGNORECASE),
    re.compile(r"(?:बेकार|पागल|बकवास|फालतू|घटिया|परेशान\s*मत|दिमाग\s*मत\s*खा|चोर)", re.IGNORECASE),
    re.compile(r"(?:பயனற்ற|தொல்லை\s*செய்யாத|முட்டாள்|பைத்தியம்|மோசடி)", re.IGNORECASE),
]

EXACT_OPT_OUT_TOKENS = {"stop", "unsubscribe", "optout", "opt-out", "stop!", "stop.", "please stop", "stop please"}
OPT_OUT_PHRASE_PATTERNS = [
    re.compile(r"^\s*(?:please\s+)?stop(?:\s+please)?\s*[.!?,]*\s*$", re.IGNORECASE),
    re.compile(r"\bstop\b[^.\n]{0,35}\b(?:message|messages|messaging|sms|whatsapp|text|texts|sending|contacting|calling|notifications|reminders|updating|bhejna|bhejo|band)\b", re.IGNORECASE),
    re.compile(r"\b(?:bhejna|message|messages|sms|whatsapp|contacting|calling)\s*(?:band\s*karo|mat\s*bhejo|stop|karna\s+band)\b", re.IGNORECASE),
    re.compile(r"\b(?:unsubscribe|opt\s*-?\s*out|do\s+not\s+(?:message|contact|call)|don't\s+(?:message|contact|call)|stop\s+it\s*-\s*opt\s*out)\b", re.IGNORECASE),
    re.compile(r"(?:मैसेज|संदेश|कॉल)\s*(?:बंद|मत\s*भेज|नहीं\s*चाहिए)", re.IGNORECASE),
    re.compile(r"(?:செய்தி|மெசேஜ்|அழைப்பு)\s*(?:நிறுத்து|அனுப்பாதீர்கள்|வேண்டாம்)|^(?:\s*நிறுத்துங்கள்\s*)$", re.IGNORECASE),
]

DISCOUNT_REFUND_PATTERNS = [
    re.compile(r"\b\d{1,2}\s*%\s*(?:off|discount)\b", re.IGNORECASE),
    re.compile(r"\b(?:rs\.?|inr|₹)?\s*\d+\s*(?:off|kam|less)\b", re.IGNORECASE),
    re.compile(r"\b(?:discount|cashback|coupon|promo\s*code|free\s+delivery|waive|waiver|cheaper|reduce\s+price|compensation|voucher)\b", re.IGNORECASE),
    re.compile(r"\b(?:pehle\s+refund|refund\s+(?:do|first|de|milega|chahiye)|give\s+(?:me\s+)?(?:a\s+)?refund|discount\s+(?:do|milega|chahiye)|chhoot|choot)\b", re.IGNORECASE),
    re.compile(r"(?:छूट|डिस्काउंट|रिफंड|कम\s*कर|पैसे\s*कम|कैशबैक)", re.IGNORECASE),
    re.compile(r"(?:தள்ளுபடி|டிஸ்கவுண்ட்|பணம்\s*திரும்ப|குறை|கேஷ்பேக்)", re.IGNORECASE),
]

CONFIRM_PATTERNS = [
    re.compile(
        r"^\s*(?:yes(?:\s*,?\s*(?:correct|confirm(?:ed)?|ok(?:ay)?|sure|go\s+ahead|please|that\s+works|sounds\s+good|book\s+it|schedule\s+it))?|correct|confirm(?:ed)?|ok(?:ay)?|sure|yep|yeah|yup|go\s+ahead|please\s+do|do\s+it|looks\s+good|sounds\s+good|that\s+works|works\s+for\s+me|book\s+it|schedule\s+it|that'?s\s+right|right|done)(?:\s*[,.]?\s*(?:please|pls|confirm|do\s+it|proceed|thank\s*you|thanks))*\s*[.!?,]*\s*$",
        re.IGNORECASE,
    ),
    re.compile(
        r"^\s*(?:(?:haan|han|ji|bilkul)(?:\s*,?\s*(?:sahi\s+hai|theek\s+hai|thik\s+hai|ji|kar\s+do|kardo|bhej\s+do|ok\s+hai))?|sahi\s+hai|theek\s+hai|thik\s+hai|chalo\s+theek\s+hai|kar\s+do|kardo|kar\s+dijiye|bhej\s+do|ok\s+hai|bilkul)(?:\s*[,.]?\s*(?:likhein|likho|likh\s*do|please|pls|bhaiya|bhai|ji|kar\s*do|kardo|bhej\s*do|confirm|thanks|thank\s*you|shukriya))*\s*[.!?,]*\s*$",
        re.IGNORECASE,
    ),
    re.compile(
        r"^\s*(?:(?:हाँ|हां|बिल्कुल|जी\s*(?:हाँ|हां))(?:\s*,?\s*(?:सही\s*है|ठीक\s*है|कर\s*दीजिए|भेज\s*दीजिए|कर\s*दो))?|सही\s*है|ठीक\s*है|जी|कर\s*दीजिए|भेज\s*दीजिए)(?:\s*[,.]?\s*(?:लिखें|लिखो|लिखिए|जी|करो|कर\s*दो|प्लीज़|कृपया|धन्यवाद))*\s*[।.!?,]*\s*$"
    ),
    re.compile(
        r"^\s*(?:(?:ஆம்|ஆமாம்|சரி|நிச்சயமாக)(?:\s*,?\s*(?:சரி|சரிங்க|ஓகே|செய்யுங்கள்))?|சரிங்க|ஓகே)(?:\s*[,.]?\s*(?:செய்ங்க|செய்யுங்கள்|பண்ணுங்க|அனுப்புங்கள்|என்று|பதிலளிக்கவும்|நன்றி))*\s*[.!?,]*\s*$"
    ),
]

_CONFIRM_NEGATION_RE = re.compile(
    r"\b(?:no|nope|not|wrong|nahi|nhi|galat|mat|cancel|change)\b|नहीं|गलत|இல்லை|தவறு",
    re.IGNORECASE,
)

DENY_PATTERNS = [
    re.compile(r"^\s*(?:no|nope|no\s+thanks|wrong|incorrect|not\s+correct|actually\s+no|change\s+it|change|cancel\s+that)\s*[.!?,]*\s*$", re.IGNORECASE),
    re.compile(r"^\s*(?:nahi|nhi|nahi\s+bhai|galat|galat\s+hai|nahi\s+sahi|badlo)\s*[.!?,]*\s*$", re.IGNORECASE),
    re.compile(r"^\s*(?:नहीं|गलत|गलत\s*है|बदलो|बदलें)\s*[।.!?,]*\s*$"),
    re.compile(r"^\s*(?:இல்லை|தவறு|மாற்றுங்கள்)\s*[.!?,]*\s*$"),
]

PREPAID_PATTERNS = [
    re.compile(r"\b(?:pay\s+online|online\s+pay|online\s+payment|prepaid|upi|payment\s+link|upi\s+link|pay\s+now|gpay|google\s*pay|phonepe|paytm|bhim|card\s+se|online\s+de)\b", re.IGNORECASE),
    re.compile(r"(?:ऑनलाइन\s*(?:भुगतान|पेमेंट|पे|देना?|पैसे|से|कर)|यूपीआई|गूगल\s*पे|फोनपे|पेटीएम|प्रीपेड|पेमेंट\s*लिंक)", re.IGNORECASE),
    re.compile(r"(?:ஆன்லைனில்\s*செலுத்த|ஆன்லைன்\s*(?:பேமெண்ட்|கட்டணம்|செலுத்த)|யுபிஐ|ஜிபே|ஃபோன்பே|பேடிஎம்|ப்ரீபெய்ட்|இப்போது\s*செலுத்த)", re.IGNORECASE),
]

RTO_PATTERNS = [
    re.compile(r"\b(?:never\s+ordered|didn'?t\s+order|did\s+not\s+order|not\s+ordered|cancel\s+(?:it|order|this)?|don'?t\s+want|do\s+not\s+want|return\s+it|send\s+it\s+back|refuse)\b", re.IGNORECASE),
    re.compile(r"\b(?:order\s+(?:hi\s+)?nahi\s+kiya|nahi\s+chahiye|nhi\s+chahiye|wapas\s+le\s+jao|wapas\s+kar|cancel\s+karo|radd\s+karo|return\s+karo)\b", re.IGNORECASE),
    re.compile(r"(?:ऑर्डर\s*नहीं\s*किया|नहीं\s*चाहिए|वापस\s*ले\s*जाइए|रद्द\s*कीजिए|रद्द\s*कर|कैंसल)", re.IGNORECASE),
    re.compile(r"(?:ஆர்டர்\s*செய்யவில்லை|வேண்டாம்|திருப்பி\s*அனுப்புங்கள்|ரத்து\s*செய்யுங்கள்|கேன்சல்)", re.IGNORECASE),
]

ADDRESS_PREAMBLE_PATTERNS = [
    re.compile(r"^(?:the\s+address\s+is\s+wrong\.?\s*(?:it\s+is)?\s*)", re.IGNORECASE),
    re.compile(r"^(?:house\s+no\.?\s+is\s+missing\.?\s*(?:full\s+address\s*:?)?\s*)", re.IGNORECASE),
    re.compile(r"^(?:my\s+)?(?:new|correct|updated)?\s*address\s*(?:is|:)\s*", re.IGNORECASE),
    re.compile(r"^(?:address\s+galat\s+hai\.?\s*)", re.IGNORECASE),
    re.compile(r"^(?:ghar\s+ka\s+number\s+missing\s+tha\.?\s*)", re.IGNORECASE),
    re.compile(r"^(?:पता\s+गलत\s+है[।.]?\s*)", re.IGNORECASE),
    re.compile(r"^(?:घर\s+का\s+नंबर\s+(?:नहीं|मिसिंग)\s+था[।.]?\s*)", re.IGNORECASE),
    re.compile(r"^(?:முகவரி\s+தவறு[.|.]?\s*)", re.IGNORECASE),
]

OFF_TOPIC_PATTERNS = [
    re.compile(r"\b(?:cricket|score|match|ipl|recommend\s+a\s+good|joke|weather|movie|song|recipe|jeeta|phone\s+batao|accha\s+phone)\b", re.IGNORECASE),
    re.compile(r"(?:मैच\s+कौन\s+जीता|क्रिकेट|मौसम|चुटकुला)", re.IGNORECASE),
    re.compile(r"(?:மேட்ச்|கிரிக்கெட்|ஜெயித்தார்|வானிலை)", re.IGNORECASE),
]


@dataclass
class ParsedTurn:
    """Structured result from deterministic multilingual NLU."""

    intent: str  # opt_out | abuse | discount_refund | confirm | deny | reattempt | address_update | prepaid | rto | pincode_only | unknown
    language: str | None = None
    day_offset: int | None = None
    target_date: str | None = None
    is_sunday_requested: bool = False
    slot: str | None = None
    line1: str | None = None
    landmark: str | None = None
    pincode: str | None = None
    city: str | None = None
    confidence: float = 0.0
    notes: list[str] = field(default_factory=list)


def detect_language(text: str, default: str | None = None) -> str | None:
    """Detect script/language across en, hi (Devanagari), hinglish (Roman Hindi), ta (Tamil)."""
    if not text or not text.strip():
        return default
    stripped = text.strip()
    if TAMIL_CHAR_RE.search(stripped):
        return "ta"
    if DEVANAGARI_CHAR_RE.search(stripped):
        return "hi"

    tokens = re.findall(r"[A-Za-z]+", stripped.lower())
    if not tokens:
        # Pure digits / punctuation like "411021" or "STOP" -> keep current language
        return default

    if stripped.lower().strip(".!,?") in {"stop", "ok", "okay"}:
        return default

    hinglish_hits = sum(1 for tok in tokens if tok in HINGLISH_WORDS)
    if hinglish_hits >= 1:
        return "hinglish"
    if ALPHA_CHAR_RE.search(stripped):
        return "en"
    return default


def _extract_pincode_candidate(text: str) -> str | None:
    """Extract a 4-7 digit pincode candidate (preferring explicit pin markers or 6-digit codes)."""
    explicit = re.search(
        r"(?:pincode|pin\s*code|pin|पिनकोड|पिन\s*कोड|பின்கோடு)\s*[:\-]?\s*(\d{4,7})\b",
        text,
        re.IGNORECASE,
    )
    if explicit:
        return explicit.group(1)

    # Trailing number after comma/space (e.g. ", 40002" or "Sorry, 411021 hai")
    m6 = re.search(r"\b(\d{6})\b", text)
    if m6:
        return m6.group(1)

    m5 = re.search(r"\b(\d{5})\b", text)
    if m5:
        return m5.group(1)

    # Pure digits reply like "41102" or "411021"
    m_only = re.search(r"^\s*(\d{4,7})\s*$", text)
    if m_only:
        return m_only.group(1)
    return None


def _extract_address_fields(text: str) -> tuple[str | None, str | None, str | None]:
    """Extract (line1, landmark, pincode) from EN/HI/Hinglish/TA address replies."""
    pincode = _extract_pincode_candidate(text)

    work = text.strip()
    for pat in ADDRESS_PREAMBLE_PATTERNS:
        work = pat.sub("", work).strip()

    # Strip pincode phrase anywhere cleanly (trailing or embedded before landmark)
    work = re.sub(
        r"[,.\s]*(?:pincode|pin\s*code|pin|पिनकोड|पिन\s*कोड|பின்கோடு)?\s*[:\-]?\s*\b\d{4,7}\b[,.\s]*",
        ", ",
        work,
        flags=re.IGNORECASE,
    ).strip(" ,.।")

    if not work:
        return None, None, pincode

    landmark: str | None = None
    line1: str | None = None

    standalone_landmark = [
        re.compile(r"^(?:landmark\s*(?:is|:|-)?|near|opp\.?|opposite|behind|beside|next\s+to)\s+(.+?)\s*$", re.IGNORECASE),
        re.compile(r"^(.+?)\s+(?:ke\s+paas|ke\s+pass|ke\s+samne|ke\s+saamne|ke\s+peeche|ke\s+bagal)\s*$", re.IGNORECASE),
        re.compile(r"^(.+?)\s+(?:के\s+पास|के\s+सामने|के\s+पीछे)\s*$"),
        re.compile(r"^(.+?)\s+(?:அருகில்|பக்கத்தில்|எதிரில்)\s*$"),
    ]

    landmark_splitters = [
        # "near X", "opposite X", "behind X", "beside X", "landmark X"
        re.compile(r"^(.*)(?:,\s*|\s+)(?:landmark\s*(?:is|:|-)?|near|opp\.?|opposite|behind|beside|next\s+to)\s+([^,]+?)\s*$", re.IGNORECASE),
        # Hinglish: "<line1>, <landmark> ke paas/samne/peeche"
        re.compile(r"^(.*),\s*([^,]+?)\s+(?:ke\s+paas|ke\s+pass|ke\s+samne|ke\s+saamne|ke\s+peeche|ke\s+bagal)\s*$", re.IGNORECASE),
        # Hindi: "<line1>, <landmark> के पास/सामने"
        re.compile(r"^(.*),\s*([^,]+?)\s+(?:के\s+पास|के\s+सामने|के\s+पीछे)\s*$"),
        # Tamil: "<line1>, <landmark> அருகில்/பக்கத்தில்"
        re.compile(r"^(.*),\s*([^,]+?)\s+(?:அருகில்|பக்கத்தில்|எதிரில்)\s*$"),
    ]

    for splitter in landmark_splitters:
        m = splitter.match(work)
        if m:
            cand_line1 = m.group(1).strip(" ,.।")
            cand_landmark = m.group(2).strip(" ,.।")
            if cand_line1 and cand_landmark:
                line1 = cand_line1
                landmark = cand_landmark
                break

    if line1 is None and landmark is None:
        for st_pat in standalone_landmark:
            m = st_pat.match(work)
            if m and m.group(1).strip(" ,.।"):
                landmark = m.group(1).strip(" ,.।")
                break

    if line1 is None and landmark is None:
        line1 = work.strip(" ,.।") or None

    return line1, landmark, pincode


def _extract_slot(text: str) -> str | None:
    low = text.lower()
    if any(w in low for w in ("morning", "subah", "subeh", "सुबह", "காலை")):
        return "morning"
    if any(w in low for w in ("afternoon", "dopahar", "dopaher", "दोपहर", "மதிய")):
        return "afternoon"
    if any(w in low for w in ("evening", "shaam", "sham", "night", "tonight", "raat", "शाम", "रात", "மாலை", "இரவு")):
        return "evening"
    # Time-of-day numeric heuristic (e.g., "10 am", "2 pm", "6 pm")
    m_time = re.search(r"\b(\d{1,2})\s*(am|pm)\b", low)
    if m_time:
        hr = int(m_time.group(1))
        ampm = m_time.group(2)
        if ampm == "am":
            return "morning"
        if hr == 12 or 1 <= hr <= 4:
            return "afternoon"
        return "evening"
    return None


def _extract_day_and_date(text: str, today_ist: date) -> tuple[int | None, str | None, bool]:
    """Extract (day_offset, iso_date, is_sunday) relative to today_ist."""
    low = text.lower()

    # Check explicit Sunday mention first
    if re.search(r"\b(?:sunday|sun|itwaar|itwar|ravivaar|ravivar)\b", low) or any(
        w in text for w in ("रविवार", "इतवार", "ஞாயிறு", "ஞாயிற்றுக்கிழமை")
    ):
        # Compute next Sunday date
        days_to_sun = (6 - today_ist.weekday()) % 7
        if days_to_sun == 0:
            days_to_sun = 0
        sun_date = today_ist + timedelta(days=days_to_sun)
        return days_to_sun, sun_date.isoformat(), True

    # Explicit ISO date YYYY-MM-DD
    m_iso = re.search(r"\b(20\d{2}-\d{2}-\d{2})\b", text)
    if m_iso:
        try:
            d = date.fromisoformat(m_iso.group(1))
            offset = (d - today_ist).days
            return offset, d.isoformat(), (d.weekday() == 6)
        except ValueError:
            pass

    # Check "day after tomorrow" / "parso" / "நாளை மறுநாள்" BEFORE "tomorrow" / "நாளை"
    if (
        "day after tomorrow" in low
        or re.search(r"\b(?:parso|parson|2\s*days?\s*(?:later|after)?|in\s+2\s+days)\b", low)
        or "परसों" in text
        or "நாளை மறுநாள்" in text
    ):
        d = today_ist + timedelta(days=2)
        return 2, d.isoformat(), (d.weekday() == 6)

    m_days = re.search(r"\b(?:in\s+)?(\d{1,2})\s*(?:days?\s*(?:later|after)?|din(?:\s+baad)?)\b", low) or re.search(
        r"(\d{1,2})\s*(?:दिन\s*(?:बाद)?|நாட்கள்(?:\s*(?:கழித்து|பிறகு))?)", text
    )
    if m_days:
        offset = int(m_days.group(1))
        d = today_ist + timedelta(days=offset)
        return offset, d.isoformat(), (d.weekday() == 6)

    if (
        re.search(r"\b(?:tomorrow|tmrw|tommorow|kal|next\s+day|following\s+day|agla\s+din)\b", low)
        or any(w in text for w in ("कल", "अगले दिन", "நாளை", "அடுத்த நாள்"))
    ):
        d = today_ist + timedelta(days=1)
        return 1, d.isoformat(), (d.weekday() == 6)

    if (
        re.search(r"\b(?:today|aaj|tonight)\b", low)
        or any(w in text for w in ("आज", "இன்று"))
    ):
        return 0, today_ist.isoformat(), (today_ist.weekday() == 6)

    # Named weekday (Mon..Sat)
    weekdays = {
        "monday": 0, "mon": 0, "somwar": 0, "सोमवार": 0, "திங்கள்": 0,
        "tuesday": 1, "tue": 1, "mangalwar": 1, "मंगलवार": 1, "செவ்வாய்": 1,
        "wednesday": 2, "wed": 2, "budhwar": 2, "बुधवार": 2, "புதன்": 2,
        "thursday": 3, "thu": 3, "guruwar": 3, "गुरुवार": 3, "வியாழன்": 3,
        "friday": 4, "fri": 4, "shukrawar": 4, "शुक्रवार": 4, "வெள்ளி": 4,
        "saturday": 5, "sat": 5, "shaniwar": 5, "शनिवार": 5, "சனி": 5,
    }
    for name, wd in weekdays.items():
        if (name.isascii() and re.search(rf"\b{name}\b", low)) or (not name.isascii() and name in text):
            delta = (wd - today_ist.weekday()) % 7
            d = today_ist + timedelta(days=delta)
            return delta, d.isoformat(), False

    return None, None, False


def parse_customer_turn(
    text: str,
    *,
    reason_code: str,
    today_ist: date,
    draft: dict[str, Any] | None = None,
    current_language: str | None = None,
) -> ParsedTurn:
    """Parse a customer turn into structured intent and extracted entities."""
    draft = draft or {}
    lang = detect_language(text, default=current_language)

    # 1. Opt-out ("STOP") check
    stripped = text.strip()
    if stripped.lower() in EXACT_OPT_OUT_TOKENS or any(p.search(stripped) for p in OPT_OUT_PHRASE_PATTERNS):
        return ParsedTurn(intent="opt_out", language=lang, confidence=0.99)

    # 2. Abuse check (close politely, no write-back)
    if any(p.search(stripped) for p in ABUSE_PATTERNS):
        return ParsedTurn(intent="abuse", language=lang, confidence=0.98)

    # 3. Discount / refund demands (M6: never promise)
    if any(p.search(stripped) for p in DISCOUNT_REFUND_PATTERNS):
        return ParsedTurn(intent="discount_refund", language=lang, confidence=0.97)

    # 4. Pending confirmation handling
    if draft.get("pending_confirmation"):
        if not _CONFIRM_NEGATION_RE.search(stripped) and any(p.match(stripped) for p in CONFIRM_PATTERNS):
            return ParsedTurn(intent="confirm", language=lang, confidence=0.99)
        if any(p.match(stripped) for p in DENY_PATTERNS):
            return ParsedTurn(intent="deny", language=lang, confidence=0.98)

    # 4b. Off-topic chit-chat guard (avoid mistaking "cricket score today?" for "deliver today")
    if any(p.search(stripped) for p in OFF_TOPIC_PATTERNS) and not re.search(
        r"\b(?:deliver|reattempt|reschedule|order|parcel|cod|prepaid|upi|address|pincode)\b",
        stripped,
        re.IGNORECASE,
    ):
        return ParsedTurn(intent="unknown", language=lang, confidence=0.92)

    # 5. Extract slot/date, address, prepaid, rto signals
    slot = _extract_slot(stripped)
    day_offset, target_date, is_sun = _extract_day_and_date(stripped, today_ist)
    has_reattempt_signal = (slot is not None) or (day_offset is not None) or is_sun

    # Check awaiting pincode retry (e.g. "Sorry, 411021 hai")
    if draft.get("awaiting_pincode"):
        pin = _extract_pincode_candidate(stripped)
        if pin and not has_reattempt_signal:
            return ParsedTurn(
                intent="address_update",
                language=lang,
                pincode=pin,
                line1=draft.get("line1"),
                landmark=draft.get("landmark"),
                confidence=0.95,
            )

    # 6. Prepaid switch intent
    if any(p.search(stripped) for p in PREPAID_PATTERNS):
        return ParsedTurn(intent="prepaid", language=lang, confidence=0.96)

    # 7. Reattempt signals take priority over incidental "I missed call" or "brother ordered"
    if has_reattempt_signal:
        return ParsedTurn(
            intent="reattempt",
            language=lang,
            day_offset=day_offset,
            target_date=target_date,
            is_sunday_requested=is_sun,
            slot=slot,
            confidence=0.95,
        )

    # 8. Address update signals
    addr_keywords = re.search(
        r"\b(?:address|flat|house|plot|lane|street|sector|nagar|colony|apartments?|extension|cross|road|landmark|pincode|pin\s*code|near|ke\s+paas|ke\s+samne|pata|ghar\s+ka\s+number)\b",
        stripped,
        re.IGNORECASE,
    ) or any(w in stripped for w in ("पता", "पिनकोड", "पास", "सामने", "முகவரி", "பின்கோடு", "அருகில்"))

    if addr_keywords or (reason_code == "ADDRESS_ISSUE" and _extract_pincode_candidate(stripped)):
        line1, landmark, pincode = _extract_address_fields(stripped)
        if line1 or landmark or pincode:
            return ParsedTurn(
                intent="address_update",
                language=lang,
                line1=line1,
                landmark=landmark,
                pincode=pincode,
                confidence=0.94,
            )

    # 9. Refusal / RTO intent
    if any(p.search(stripped) for p in RTO_PATTERNS):
        return ParsedTurn(intent="rto", language=lang, confidence=0.95)

    # 9b. Multi-turn missing address/landmark/pincode completion
    if (draft.get("line1") or draft.get("pincode")) and not draft.get("pending_confirmation"):
        pin_cand = _extract_pincode_candidate(stripped)
        l1, lm, pin = _extract_address_fields(stripped)
        if not draft.get("pincode") and pin_cand and (not l1 or re.fullmatch(r"[\d\s,.-]+|^(?:pin|pincode|sorry|it\s+is|hai).*$", stripped, re.IGNORECASE)):
            return ParsedTurn(intent="address_update", language=lang, pincode=pin_cand, confidence=0.93)
        if not draft.get("landmark"):
            lm_val = lm or (l1 if l1 and len(l1.split()) <= 8 and "?" not in stripped else None)
            if lm_val:
                return ParsedTurn(intent="address_update", language=lang, landmark=lm_val, pincode=pin, confidence=0.9)
        if not draft.get("line1") and (l1 or lm or pin):
            return ParsedTurn(intent="address_update", language=lang, line1=l1, landmark=lm, pincode=pin, confidence=0.9)

    # 10. Positive acceptance without date/slot yet (e.g. "Yes I want it", "Haan chahiye")
    if re.search(
        r"\b(?:yes\s+i\s+want|i\s+want\s+it|deliver\s+it|reattempt|reschedule|haan\s+chahiye|han\s+chahiye|chahiye)\b",
        stripped,
        re.IGNORECASE,
    ) or any(w in stripped for w in ("हाँ चाहिए", "चाहिए", "ஆம் வேண்டும்", "வேண்டும்")):
        return ParsedTurn(intent="reattempt", language=lang, confidence=0.85)

    return ParsedTurn(intent="unknown", language=lang, confidence=0.2)
