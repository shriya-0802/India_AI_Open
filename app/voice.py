"""Outbound AI Voice Call script generator, PII-safe TTS prep, WAV ringtone fallback, TwiML XML builder, and IVR handler."""

from __future__ import annotations

from html import escape
import math
import struct
from typing import Any
import uuid

from app.config import Settings
from app.db import Database
from app.pii import mask_pii


VOICE_SCRIPTS = {
    "en": (
        "Hello {name}, this is Dellivery calling about your Cash on Delivery order from {brand} "
        "for rupees {cod_amount}. Our rider could not complete delivery. "
        "Press 1 to reschedule delivery for tomorrow morning. "
        "Press 2 to receive an online payment link. "
        "Press 3 to cancel the order."
    ),
    "hi": (
        "नमस्ते {name}, यह डेलिवरी की ओर से आपके {brand} के ₹{cod_amount} कैश ऑन डिलीवरी ऑर्डर के लिए कॉल है। "
        "कल सुबह पुनः डिलीवरी के लिए 1 दबाएं। "
        "ऑनलाइन भुगतान लिंक के लिए 2 दबाएं। "
        "ऑर्डर रद्द करने के लिए 3 दबाएं।"
    ),
    "hinglish": (
        "Namaste {name}, Dellivery se aapke {brand} ke ₹{cod_amount} COD order ke baare mein call hai. "
        "Kal subah re-delivery ke liye 1 dabayein. "
        "Online payment link ke liye 2 dabayein. "
        "Order cancel karne ke liye 3 dabayein."
    ),
    "ta": (
        "வணக்கம் {name}, இது டெலிவரி நிறுவனத்திலிருந்து உங்கள் {brand} ₹{cod_amount} COD ஆர்டர் குறித்த அழைப்பு. "
        "நாளை காலை மீண்டும் டெலிவரி செய்ய 1 அழுத்தவும். "
        "ஆன்லைன் கட்டண இணைப்பிற்கு 2 அழுத்தவும். "
        "ஆர்டரை ரத்து செய்ய 3 அழுத்தவும்."
    ),
}


def build_voice_script(conv: dict[str, Any], *, mask_customer_name: bool = False) -> str:
    lang = conv.get("language") or "en"
    tpl = VOICE_SCRIPTS.get(lang, VOICE_SCRIPTS["en"])
    raw_name = "Valued Customer" if mask_customer_name else (conv.get("customer_name") or "Customer")
    return tpl.format(
        name=raw_name,
        brand=conv.get("brand") or "Dellivery",
        cod_amount=int(conv.get("cod_amount") or 0),
    )


def prepare_safe_tts_text(script: str, conv: dict[str, Any]) -> str:
    """Mask customer PII before sending script text to external Gemini TTS (M6)."""
    return mask_pii(
        script,
        customer_name=conv.get("customer_name"),
        phone=conv.get("customer_phone"),
        address_line1=conv.get("address_line1"),
        mask_street_heuristics=True,
    ).replace("[NAME]", "Valued Customer")


def build_fallback_ivr_wav() -> bytes:
    """Generate a warm 1.8s stereo-compatible 16-bit PCM WAV ringback chime for offline fallback."""
    sample_rate = 16000
    duration_sec = 1.8
    total_samples = int(sample_rate * duration_sec)
    frames = bytearray()
    for i in range(total_samples):
        t = i / sample_rate
        # Two gentle Indian phone ringback chimes (0.0-0.45s and 0.75-1.20s) + warm confirm tone
        if t < 0.45:
            env = math.sin(math.pi * (t / 0.45))
            val = 0.25 * env * (math.sin(2 * math.pi * 440.0 * t) + math.sin(2 * math.pi * 480.0 * t))
        elif 0.75 <= t < 1.20:
            local = t - 0.75
            env = math.sin(math.pi * (local / 0.45))
            val = 0.25 * env * (math.sin(2 * math.pi * 440.0 * t) + math.sin(2 * math.pi * 480.0 * t))
        elif 1.35 <= t < 1.65:
            local = t - 1.35
            env = math.sin(math.pi * (local / 0.30))
            val = 0.20 * env * math.sin(2 * math.pi * 660.0 * t)
        else:
            val = 0.0
        sample = max(-32767, min(32767, int(val * 32767)))
        frames.extend(struct.pack("<h", sample))

    data_size = len(frames)
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_size,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        sample_rate,
        sample_rate * 2,
        2,
        16,
        b"data",
        data_size,
    )
    return header + bytes(frames)


def build_twiml_response(conv: dict[str, Any], gather_action_url: str) -> str:
    """Return Twilio-compatible TwiML XML for automated outbound voice fallback."""
    lang_map = {"en": "en-IN", "hi": "hi-IN", "hinglish": "en-IN", "ta": "ta-IN"}
    voice_lang = lang_map.get(conv.get("language") or "en", "en-IN")
    script = escape(build_voice_script(conv))
    action_esc = escape(gather_action_url)
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        "<Response>\n"
        f'  <Gather numDigits="1" action="{action_esc}" method="POST" timeout="8">\n'
        f'    <Say language="{voice_lang}">{script}</Say>\n'
        "  </Gather>\n"
        f'  <Say language="{voice_lang}">Thank you. Our team will follow up if needed.</Say>\n'
        "</Response>"
    )


def trigger_outbound_voice_call(
    db: Database,
    settings: Settings,
    conv: dict[str, Any],
) -> dict[str, Any]:
    """Create and persist an outbound voice call record for a non-responsive customer."""
    call_id = f"CALL-{uuid.uuid4().hex[:10].upper()}"
    script = build_voice_script(conv)
    call = db.create_voice_call(
        {
            "id": call_id,
            "conversation_id": conv["id"],
            "awb": conv["awb"],
            "language": conv.get("language") or "en",
            "script": script,
            "status": "initiated",
            "transcript": f"[AI Voice IVR -> Customer]: {script}",
        }
    )
    db.update_conversation(
        conv["id"],
        voice_call_triggered=True,
        cost_inr=round(float(conv.get("cost_inr", 0.0)) + settings.voice_call_cost_inr, 4),
    )
    db.add_timeline_event(
        awb=conv["awb"],
        conversation_id=conv["id"],
        source="voice",
        event="VOICE_CALL_TRIGGERED",
        detail=f"Outbound IVR call {call_id} ({conv.get('language', 'en')})",
    )
    db.add_message(
        conv["id"],
        "voice",
        f"[Outbound Voice Call {call_id}] {script}",
        language=conv.get("language"),
        metadata={"voice_call_id": call_id},
    )
    return call
