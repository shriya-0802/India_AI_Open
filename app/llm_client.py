"""Optional PII-masked LLM fallback client with token & INR cost tracking (M6, G1)."""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx

from app.config import Settings
from app.pii import check_no_false_promises, mask_pii

logger = logging.getLogger(__name__)

# Conservative blended INR per 1k tokens for lightweight routing models (approx USD 0.15-0.60/1M @ 85 INR/USD)
INR_PER_1K_INPUT_TOKENS = 0.015
INR_PER_1K_OUTPUT_TOKENS = 0.055


class LLMResponse:
    """Structured response from optional LLM fallback."""

    def __init__(
        self,
        *,
        intent: str,
        reply: str,
        day_offset: int | None = None,
        slot: str | None = None,
        tokens_in: int = 0,
        tokens_out: int = 0,
        cost_inr: float = 0.0,
    ) -> None:
        self.intent = intent
        self.reply = reply
        self.day_offset = day_offset
        self.slot = slot
        self.tokens_in = tokens_in
        self.tokens_out = tokens_out
        self.cost_inr = cost_inr


class PIISafeLLMClient:
    """Wrapper for OpenAI / Gemini / Anthropic APIs that masks all PII before calling out."""

    def __init__(self, settings: Settings) -> None:
        self.provider = (settings.llm_provider or "none").lower().strip()
        self.api_key = settings.llm_api_key.strip()
        self.model = settings.llm_model.strip()

    @property
    def enabled(self) -> bool:
        return self.provider in {"openai", "gemini", "anthropic"} and bool(self.api_key)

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
            "You are Dellivery's NDR rescue assistant helping a D2C COD customer resolve a failed delivery.\n"
            f"Brand: {conversation.get('brand')} | Tone: {tone} | Reason: {conversation.get('reason_code')}\n"
            f"Allowed actions: {', '.join(allowed_actions)}.\n"
            "Strict policy:\n"
            "1. Reply in the customer's language/script (English, Hinglish, Devanagari Hindi, or Tamil).\n"
            "2. NEVER promise discounts, cashback, coupons, free delivery, or refunds.\n"
            "3. Never include phone numbers or personal addresses.\n"
            "4. Keep replies concise (1-3 sentences) and steer back to delivery resolution if off-topic.\n"
            'Return strict JSON: {"intent":"reattempt|address_update|prepaid|rto|opt_out|abuse|discount_refund|redirect","day_offset":null|0|1|2|3,"slot":null|"morning"|"afternoon"|"evening","reply":"..."}'
        )

        user_prompt = (
            f"City: {conversation.get('city', 'Unknown')}\n"
            f"COD Amount: INR {conversation.get('cod_amount', 0)}\n"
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
            raw_text, tokens_in, tokens_out = await self._call_provider(system_prompt, user_prompt)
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
                tokens_in=tokens_in,
                tokens_out=tokens_out,
                cost_inr=round(cost_inr, 4),
            )
        except Exception as exc:
            logger.warning("Optional LLM call failed; falling back to deterministic engine: %s", exc)
            return None

    async def _call_provider(self, system_prompt: str, user_prompt: str) -> tuple[str, int, int]:
        async with httpx.AsyncClient(timeout=12.0) as client:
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
                )

            if self.provider == "gemini":
                model = self.model or "gemini-2.5-flash"
                resp = await client.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    params={"key": self.api_key},
                    json={
                        "systemInstruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json"},
                    },
                )
                resp.raise_for_status()
                body = resp.json()
                text = body["candidates"][0]["content"]["parts"][0]["text"]
                usage = body.get("usageMetadata") or {}
                return (
                    text,
                    int(usage.get("promptTokenCount", 200)),
                    int(usage.get("candidatesTokenCount", 80)),
                )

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
