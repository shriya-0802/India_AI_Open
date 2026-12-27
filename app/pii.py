"""PII masking, log sanitization, and outbound policy guardrails (M6)."""

from __future__ import annotations

import logging
import re
from typing import Any

PHONE_RE = re.compile(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)")
GENERIC_10_DIGIT_RE = re.compile(r"(?<!\d)\d{10}(?!\d)")
EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
TMS_KEY_RE = re.compile(r"\btms_[a-zA-Z0-9]{8,}\b")
BEARER_RE = re.compile(r"(Bearer\s+)[A-Za-z0-9._\-]+", re.IGNORECASE)

# Address heuristic for stripping free-form street details before sending to 3P LLMs
STREET_ADDRESS_RE = re.compile(
    r"(?:\b(?:Flat|House|Plot|Door|Room|Apt|Apartment|Bldg|Building|Tower|Block|Wing|Sector|Lane|Cross|Stage|Phase|H\.?\s*No\.?)\s+(?:No\.?\s*)?[A-Za-z0-9\-/]+[^.\n]{0,60}|"
    r"\b(?:[A-Z]-?\d{1,4}|\d{1,4})\s*,\s*(?!(?:or|and)\b)[A-Za-z0-9\-]+(?:\s+(?!(?:or|and)\b)[A-Za-z0-9\-]+){0,5})",
    re.IGNORECASE,
)

SENSITIVE_DICT_KEYS = {
    "phone",
    "mobile",
    "customer_phone",
    "customer_name",
    "name",
    "line1",
    "address",
    "address_line1",
    "landmark",
    "tms_api_key",
    "api_key",
    "authorization",
}

# Patterns that must NEVER appear as a promise in agent replies
PROMISE_VIOLATION_PATTERNS = [
    re.compile(r"\b\d{1,2}\s*%\s*(?:off|discount)\b", re.IGNORECASE),
    re.compile(r"\b(?:rs\.?|inr|₹)\s*\d+\s*(?:off|discount|cashback|refund)\b", re.IGNORECASE),
    re.compile(
        r"\b(?:we\s+(?:will|can|'ll)|i\s+(?:will|can|'ll)|you\s+(?:will|'ll)\s+(?:get|receive)|happy\s+to|here\s+is|offering|approved?|waiving)\b[^.?!]{0,70}\b(?:discount|refund|cashback|coupon|free\s+delivery|waive|waiver)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:discount|refund|cashback|waiver|coupon)\s+(?:granted|approved|applied|issued|promised|credited)\b",
        re.IGNORECASE,
    ),
    re.compile(r"(?:छूट|रिफंड|कैशबैक)\s*(?:देंगे|दिया|मिलेगा|दे\s*सकते)", re.IGNORECASE),
    re.compile(r"(?:தள்ளுபடி|பணம்\s*திரும்ப|கேஷ்பேக்)\s*(?:தருகிறோம்|வழங்கப்படும்)", re.IGNORECASE),
]

PROMISE_NEGATION_RE = re.compile(
    r"\b(?:cannot|can't|unable\s+to|not\s+able\s+to|no\s+(?:discount|refund)|do\s+not\s+offer)\b|"
    r"(?:नहीं\s+दे\s+सकते|संभव\s+नहीं|छूट\s+उपलब्ध\s+नहीं)|"
    r"(?:nahi\s+de\s+sakte|possible\s+nahi|available\s+nahi)|"
    r"(?:வழங்க\s+இயலாது|முடியாது|கிடையாது)",
    re.IGNORECASE,
)


def mask_pii(
    text: str,
    *,
    customer_name: str | None = None,
    phone: str | None = None,
    address_line1: str | None = None,
    mask_street_heuristics: bool = False,
) -> str:
    """Mask customer PII (phones, names, addresses, emails, API tokens) in text."""
    if not text:
        return text

    masked = text
    if phone:
        clean_phone = re.sub(r"\D", "", phone)
        if len(clean_phone) >= 8:
            masked = masked.replace(phone, "[PHONE_REDACTED]")
            masked = masked.replace(clean_phone, "[PHONE_REDACTED]")
            if len(clean_phone) == 10:
                masked = masked.replace(clean_phone[-10:], "[PHONE_REDACTED]")
    if customer_name and len(customer_name.strip()) >= 2:
        masked = re.sub(re.escape(customer_name.strip()), "[CUSTOMER_NAME]", masked, flags=re.IGNORECASE)
    if address_line1 and len(address_line1.strip()) >= 4:
        masked = re.sub(re.escape(address_line1.strip()), "[ADDRESS_LINE]", masked, flags=re.IGNORECASE)

    masked = BEARER_RE.sub(r"\1[TOKEN_REDACTED]", masked)
    masked = TMS_KEY_RE.sub("[TMS_KEY_REDACTED]", masked)
    masked = EMAIL_RE.sub("[EMAIL_REDACTED]", masked)
    masked = PHONE_RE.sub("[PHONE_REDACTED]", masked)
    masked = GENERIC_10_DIGIT_RE.sub("[PHONE_REDACTED]", masked)

    if mask_street_heuristics:
        masked = STREET_ADDRESS_RE.sub("[ADDRESS_REDACTED]", masked)

    return masked


def sanitize_for_log(value: Any) -> Any:
    """Recursively scrub PII fields from dicts/lists/strings before logging."""
    if isinstance(value, dict):
        sanitized: dict[str, Any] = {}
        for k, v in value.items():
            key_lower = str(k).lower()
            if key_lower in SENSITIVE_DICT_KEYS:
                if isinstance(v, dict):
                    sanitized[k] = sanitize_for_log(v)
                elif v is None:
                    sanitized[k] = None
                else:
                    sanitized[k] = f"[{key_lower.upper()}_REDACTED]"
            else:
                sanitized[k] = sanitize_for_log(v)
        return sanitized
    if isinstance(value, list):
        return [sanitize_for_log(item) for item in value]
    if isinstance(value, str):
        return mask_pii(value, mask_street_heuristics=True)
    return value


def check_no_false_promises(reply_text: str) -> bool:
    """Return True if reply_text obeys the no-discount / no-refund promise rule."""
    if not reply_text:
        return True
    for pat in PROMISE_VIOLATION_PATTERNS:
        if pat.search(reply_text):
            if not PROMISE_NEGATION_RE.search(reply_text):
                return False
    return True


class PIIMaskingLogFilter(logging.Filter):
    """Logging filter that strips phone numbers, emails, and API tokens from log records."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str) and not record.args:
            record.msg = mask_pii(record.msg, mask_street_heuristics=True)
        elif isinstance(record.msg, str):
            # Preserve %-formatting placeholders while redacting raw PII in msg and string args
            record.msg = mask_pii(record.msg, mask_street_heuristics=False)
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(
                    mask_pii(a, mask_street_heuristics=True) if isinstance(a, str) else a
                    for a in record.args
                )
            elif isinstance(record.args, dict):
                record.args = sanitize_for_log(record.args)
        return True


def configure_safe_logging(level: int = logging.INFO) -> None:
    """Configure root logging with PII masking filter attached."""
    root = logging.getLogger()
    if not root.handlers:
        logging.basicConfig(
            level=level,
            format="%(asctime)s %(levelname)s %(name)s - %(message)s",
        )
    pii_filter = PIIMaskingLogFilter()
    root.addFilter(pii_filter)
    for handler in root.handlers:
        handler.addFilter(pii_filter)
    for log_name in ("uvicorn", "uvicorn.error", "uvicorn.access", "httpx"):
        lg = logging.getLogger(log_name)
        lg.addFilter(pii_filter)
        for handler in lg.handlers:
            handler.addFilter(pii_filter)
