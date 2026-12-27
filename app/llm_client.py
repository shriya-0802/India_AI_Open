"""Optional PII-masked LLM & Gemini TTS client with automatic model fallback and INR cost tracking (M6, G1)."""

from __future__ import annotations

import base64
import json
import logging
import struct
from typing import Any

import httpx

from app.config import Settings
from app.pii import check_no_false_promises, mask_pii

logger = logging.getLogger(__name__)

# Conservative blended INR per 1k tokens for lightweight routing models
INR_PER_1K_INPUT_TOKENS = 0.015
INR_PER_1K_OUTPUT_TOKENS = 0.055

DEFAULT_GEMINI_CHAT_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
    "gemini-flash-lite-latest",
)
DEFAULT_GEMINI_TTS_MODELS = (
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
)


def _pcm16_to_wav(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
    """Wrap raw 16-bit signed PCM audio into a standard RIFF WAV container."""
    bits_per_sample = 16
    byte_rate = sample_rate * channels * (bits_per_sample // 8)
    block_align = channels * (bits_per_sample // 8)
    data_size = len(pcm_bytes)
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_size,
        b"WAVE",
        b"fmt ",
        16,
        1,
        channels,
        sample_rate,
        byte_rate,
        block_align,
        bits_per_sample,
        b"data",
        data_size,
    )
    return header + pcm_bytes


class LLMResponse:
    """Structured response from optional LLM fallback."""

    def __init__(
        self,
        *,
        intent: str,
        reply: str,
        day_offset: int | None = None,
        slot: str | None = None,
        line1: str | None = None,
        landmark: str | None = None,
        pincode: str | None = None,
        tokens_in: int = 0,
        tokens_out: int = 0,
        cost_inr: float = 0.0,
        model_used: str = "",
    ) -> None:
        self.intent = intent
        self.reply = reply
        self.day_offset = day_offset
        self.slot = slot
        self.line1 = line1
        self.landmark = landmark
        self.pincode = pincode
        self.tokens_in = tokens_in
        self.tokens_out = tokens_out
        self.cost_inr = cost_inr
        self.model_used = model_used


class PIISafeLLMClient:
    """Wrapper for Gemini / OpenAI / Anthropic APIs that masks all PII before calling out."""

    def __init__(self, settings: Settings) -> None:
        self.provider = settings.effective_llm_provider
        self.api_key = settings.effective_llm_api_key
        self.model = (settings.llm_model or "").strip() or "gemini-3.5-flash-lite"
        self.tts_model = (getattr(settings, "gemini_tts_model", "") or "").strip() or "gemini-3.8-flash-lite-tts"

    @property
    def enabled(self) -> bool:
        return self.provider in {"openai", "gemini", "anthropic"} and bool(self.api_key)

    def configure(
        self,
        *,
        provider: str | None = None,
        api_key: str | None = None,
        model: str | None = None,
        tts_model: str | None = None,
    ) -> None:
        """Update runtime AI configuration cleanly without restarting the server."""
        if provider is not None:
            self.provider = provider.lower().strip()
        if api_key is not None:
            self.api_key = api_key.strip()
            if self.api_key and self.provider in {"", "none", "auto"}:
                self.provider = "gemini"
        if model is not None and model.strip():
            self.model = model.strip()
        if tts_model is not None and tts_model.strip():
            self.tts_model = tts_model.strip()

    def status(self) -> dict[str, Any]:
        """Return safe status summary (never exposes the raw key)."""
        k = self.api_key
        masked = f"{k[:5]}••••{k[-4:]}" if len(k) > 10 else ("Configured" if k else "")
        return {
            "enabled": self.enabled,
            "provider": self.provider if self.enabled else "none",
            "model": self.model or "gemini-3.5-flash-lite",
            "tts_model": self.tts_model or "gemini-3.8-flash-lite-tts",
            "key_masked": masked,
        }

    def build_masked_prompt(
        self,
        *,
        conversation: dict[str, Any],
        history: list[dict[str, Any]],
        latest_text: str,
        allowed_actions: list[str],
        tone: str,
    ) -> tuple[str, str]:
        """Build system and user prompts with ALL customer PII masked (M6)."""
        name = conversation.get("customer_name")
        phone = conversation.get("customer_phone")
        addr = conversation.get("address_line1")

        safe_history_lines: list[str] = []
        for msg in history[-6:]:
            role = msg.get("sender", "user")
            masked_msg = mask_pii(
                msg.get("text", ""),
                customer_name=name,
                phone=phone,
                address_line1=addr,
                mask_street_heuristics=True,
            )
            safe_history_lines.append(f"{role}: {masked_msg}")

        safe_latest = mask_pii(
            latest_text,
            customer_name=name,
            phone=phone,
            address_line1=addr,
            mask_street_heuristics=True,
        )

        system_prompt = (
            "You are Dellivery Care's empathetic AI recovery assistant helping a D2C COD shopper resolve a failed delivery.\n"
            f"Brand: {conversation.get('brand')} | Tone: {tone} | Failure Reason: {conversation.get('reason_code')}\n"
            f"Allowed actions: {', '.join(allowed_actions)}.\n"
            "Strict policy:\n"
            "1. Reply warmly in the shopper's exact language/script (English, Hinglish, Devanagari Hindi, or Tamil).\n"
            "2. NEVER promise discounts, cashback, coupons, free delivery, or refunds.\n"
            "3. Never invent or repeat raw phone numbers or personal street addresses.\n"
            "4. Keep replies concise (1-3 natural sentences) and guide smoothly toward re-attempt slot, corrected address + 6-digit pincode, UPI prepaid payment, or return confirmation.\n"
            'Return strict JSON: {"intent":"confirm|deny|reattempt|address_update|prepaid|rto|opt_out|abuse|discount_refund|redirect","day_offset":null|0|1|2|3,"slot":null|"morning"|"afternoon"|"evening","line1":null|string,"landmark":null|string,"pincode":null|string,"reply":string}'
        )
        pending_note = (
            f"\nPending confirmation action: {conversation.get('draft', {}).get('pending_confirmation')}"
            if (conversation.get("draft") or {}).get("pending_confirmation")
            else ""
        )

        user_prompt = (
            f"City: {conversation.get('city', 'Unknown')}\n"
            f"Status: {conversation.get('status', 'open')} | COD Amount: INR {conversation.get('cod_amount', 0)}"
            f"{pending_note}\n"
            f"History:\n" + "\n".join(safe_history_lines) + f"\nLatest customer message: {safe_latest}"
        )
        return system_prompt, user_prompt

    async def classify_and_reply(
        self,
        *,
        conversation: dict[str, Any],
        history: list[dict[str, Any]],
        latest_text: str,
        allowed_actions: list[str],
        tone: str,
    ) -> LLMResponse | None:
        if not self.enabled:
            return None

        system_prompt, user_prompt = self.build_masked_prompt(
            conversation=conversation,
            history=history,
            latest_text=latest_text,
            allowed_actions=allowed_actions,
            tone=tone,
        )

        try:
            raw_text, tokens_in, tokens_out, used_model = await self._call_provider(system_prompt, user_prompt)
            parsed = self._parse_json(raw_text)
            if not parsed or not parsed.get("reply"):
                return None
            reply = str(parsed["reply"]).strip()
            if not check_no_false_promises(reply):
                logger.warning("LLM output blocked by no-false-promise safety filter")
                return None
            cost_inr = (tokens_in / 1000.0) * INR_PER_1K_INPUT_TOKENS + (tokens_out / 1000.0) * INR_PER_1K_OUTPUT_TOKENS
            return LLMResponse(
                intent=str(parsed.get("intent", "redirect")),
                reply=reply,
                day_offset=parsed.get("day_offset"),
                slot=parsed.get("slot"),
                line1=parsed.get("line1"),
                landmark=parsed.get("landmark"),
                pincode=parsed.get("pincode"),
                tokens_in=tokens_in,
                tokens_out=tokens_out,
                cost_inr=round(cost_inr, 4),
                model_used=used_model,
            )
        except Exception as exc:
            logger.warning("Optional LLM call failed; falling back to deterministic engine: %s", exc)
            return None

    async def suggest_ops_reply(
        self,
        *,
        conversation: dict[str, Any],
        history: list[dict[str, Any]],
        tone: str,
        allowed_actions: list[str],
    ) -> dict[str, Any]:
        """Generate a PII-masked empathetic reply suggestion for human ops agents."""
        lang = conversation.get("language") or "en"
        fallback_map = {
            "en": f"Hi! We're reviewing your {conversation.get('brand', 'Dellivery')} parcel ({conversation.get('awb')}). Would tomorrow morning (9 AM-1 PM) or an online UPI link work best for you?",
            "hinglish": f"Namaste! Aapke {conversation.get('brand', 'Dellivery')} order ({conversation.get('awb')}) ke liye hum kal subah delivery schedule kar sakte hain ya UPI link bhej sakte hain — bataiye kya suvidhajanak rahega?",
            "hi": f"नमस्ते! आपके {conversation.get('brand', 'Dellivery')} ऑर्डर ({conversation.get('awb')}) के लिए हम कल सुबह डिलीवरी शेड्यूल कर सकते हैं या ऑनलाइन UPI लिंक भेज सकते हैं। कृपया बताएं।",
            "ta": f"வணக்கம்! உங்கள் {conversation.get('brand', 'Dellivery')} ஆர்டர் ({conversation.get('awb')}) நாளை காலை டெலிவரி செய்யலாமா அல்லது ஆன்லைன் UPI இணைப்பு அனுப்பலாமா?",
        }
        if not self.enabled:
            return {
                "suggestion": fallback_map.get(lang, fallback_map["en"]),
                "source": "template",
                "model": "deterministic",
            }

        sys_p, usr_p = self.build_masked_prompt(
            conversation=conversation,
            history=history,
            latest_text="(Draft the next warm, helpful human care agent response to help close this delivery hold cleanly without making refund/discount promises.)",
            allowed_actions=allowed_actions,
            tone=tone,
        )
        try:
            raw_text, tokens_in, tokens_out, used_model = await self._call_provider(sys_p, usr_p)
            parsed = self._parse_json(raw_text)
            reply = str((parsed or {}).get("reply") or "").strip()
            if reply and check_no_false_promises(reply):
                return {
                    "suggestion": reply,
                    "source": "gemini",
                    "model": used_model,
                    "tokens_in": tokens_in,
                    "tokens_out": tokens_out,
                }
        except Exception as exc:
            logger.warning("Gemini ops suggestion failed; using localized template: %s", exc)

        return {
            "suggestion": fallback_map.get(lang, fallback_map["en"]),
            "source": "template",
            "model": "fallback",
        }

    async def ping(self) -> dict[str, Any]:
        """Verify live Gemini/LLM connectivity and return active responding model."""
        if not self.enabled:
            return {"ok": False, "error": "No LLM API key configured."}
        raw, t_in, t_out, used_model = await self._call_provider(
            'Respond in strict JSON: {"reply":"OK","intent":"redirect"}',
            "Reply with OK.",
        )
        return {
            "ok": True,
            "model": used_model,
            "tokens_in": t_in,
            "tokens_out": t_out,
            "sample": raw[:80],
        }

    async def synthesize_speech_wav(self, text: str, language: str = "en") -> tuple[bytes, str] | None:
        """Synthesize natural spoken WAV audio via Gemini TTS when Gemini API key is configured."""
        if self.provider != "gemini" or not self.api_key or not text.strip():
            return None

        voice_by_lang = {
            "en": "Kore",
            "hinglish": "Kore",
            "hi": "Aoede",
            "ta": "Aoede",
        }
        voice_name = voice_by_lang.get(language or "en", "Kore")
        candidates: list[str] = []
        for m in (self.tts_model, *DEFAULT_GEMINI_TTS_MODELS):
            if m and m not in candidates:
                candidates.append(m)

        async with httpx.AsyncClient(timeout=18.0) as client:
            for model in candidates:
                try:
                    resp = await client.post(
                        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                        headers={"x-goog-api-key": self.api_key},
                        json={
                            "contents": [{"parts": [{"text": text}]}],
                            "generationConfig": {
                                "responseModalities": ["AUDIO"],
                                "speechConfig": {
                                    "voiceConfig": {
                                        "prebuiltVoiceConfig": {"voiceName": voice_name},
                                    }
                                },
                            },
                        },
                    )
                    if resp.status_code in (404, 429, 500, 502, 503):
                        logger.warning("Gemini TTS model %s returned %s; trying next", model, resp.status_code)
                        continue
                    resp.raise_for_status()
                    body = resp.json()
                    parts = body.get("candidates", [{}])[0].get("content", {}).get("parts", [])
                    inline = next((p.get("inlineData") for p in parts if p.get("inlineData")), None)
                    if not inline or not inline.get("data"):
                        continue
                    audio_bytes = base64.b64decode(inline["data"])
                    mime = (inline.get("mimeType") or "").lower()
                    if not audio_bytes.startswith(b"RIFF") or "l16" in mime or "pcm" in mime:
                        audio_bytes = _pcm16_to_wav(audio_bytes, sample_rate=24000, channels=1)
                    return audio_bytes, model
                except Exception as exc:
                    logger.warning("Gemini TTS call failed for %s: %s", model, exc)
                    continue
        return None

    async def _call_provider(self, system_prompt: str, user_prompt: str) -> tuple[str, int, int, str]:
        async with httpx.AsyncClient(timeout=14.0) as client:
            if self.provider == "openai":
                model = self.model or "gpt-4o-mini"
                resp = await client.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json={
                        "model": model,
                        "temperature": 0.1,
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    },
                )
                resp.raise_for_status()
                body = resp.json()
                usage = body.get("usage") or {}
                return (
                    body["choices"][0]["message"]["content"],
                    int(usage.get("prompt_tokens", 200)),
                    int(usage.get("completion_tokens", 80)),
                    model,
                )

            if self.provider == "gemini":
                candidates: list[str] = []
                for m in (self.model, *DEFAULT_GEMINI_CHAT_MODELS):
                    if m and m not in candidates:
                        candidates.append(m)

                last_exc: Exception | None = None
                for model in candidates:
                    try:
                        resp = await client.post(
                            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                            headers={"x-goog-api-key": self.api_key},
                            json={
                                "systemInstruction": {"parts": [{"text": system_prompt}]},
                                "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                                "generationConfig": {"temperature": 0.15, "responseMimeType": "application/json"},
                            },
                        )
                        if resp.status_code in (404, 429, 500, 502, 503):
                            logger.warning("Gemini model %s returned %s; trying fallback", model, resp.status_code)
                            last_exc = httpx.HTTPStatusError(
                                f"HTTP {resp.status_code} on {model}", request=resp.request, response=resp
                            )
                            continue
                        resp.raise_for_status()
                        body = resp.json()
                        text = body["candidates"][0]["content"]["parts"][0]["text"]
                        usage = body.get("usageMetadata") or {}
                        return (
                            text,
                            int(usage.get("promptTokenCount", 200)),
                            int(usage.get("candidatesTokenCount", 80)),
                            model,
                        )
                    except httpx.HTTPStatusError as exc:
                        if exc.response.status_code in (401, 403):
                            raise
                        last_exc = exc
                        continue
                if last_exc:
                    raise last_exc
                raise RuntimeError("No Gemini chat models succeeded")

            if self.provider == "anthropic":
                model = self.model or "claude-3-5-haiku-latest"
                resp = await client.post(
                    "https://api.anthropic.com/v1/messages",
                    headers={
                        "x-api-key": self.api_key,
                        "anthropic-version": "2023-06-01",
                    },
                    json={
                        "model": model,
                        "max_tokens": 300,
                        "system": system_prompt,
                        "messages": [{"role": "user", "content": user_prompt}],
                    },
                )
                resp.raise_for_status()
                body = resp.json()
                usage = body.get("usage") or {}
                return (
                    body["content"][0]["text"],
                    int(usage.get("input_tokens", 200)),
                    int(usage.get("output_tokens", 80)),
                    model,
                )

        raise ValueError(f"Unsupported LLM provider: {self.provider}")

    @staticmethod
    def _parse_json(raw: str) -> dict[str, Any] | None:
        cleaned = raw.strip()
        if cleaned.startswith("```"):
            cleaned = cleaned.strip("`")
            if cleaned.startswith("json"):
                cleaned = cleaned[4:].strip()
        try:
            obj = json.loads(cleaned)
            return obj if isinstance(obj, dict) else None
        except json.JSONDecodeError:
            return None
