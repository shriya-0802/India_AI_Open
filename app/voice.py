"""Bonus: Outbound AI Voice Call script generator, TwiML XML builder, and IVR handler."""

from __future__ import annotations

from html import escape
import uuid
from typing import Any

from app.config import Settings
from app.db import Database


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


def build_voice_script(conv: dict[str, Any]) -> str:
    lang = conv.get("language") or "en"
    tpl = VOICE_SCRIPTS.get(lang, VOICE_SCRIPTS["en"])
    return tpl.format(
        name=conv.get("customer_name") or "Customer",
        brand=conv.get("brand") or "Dellivery",
        cod_amount=int(conv.get("cod_amount") or 0),
    )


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
