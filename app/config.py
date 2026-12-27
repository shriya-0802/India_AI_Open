"""Application configuration and IST time helpers."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict

IST = timezone(timedelta(hours=5, minutes=30))


class Settings(BaseSettings):
    """Runtime settings loaded from environment and optional .env file."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    tms_base_url: str = "https://d2fx6o52qv8n2b.cloudfront.net"
    tms_api_key: str = ""
    enable_eval_hooks: bool = True

    database_path: str = "./dellivery_ndr.db"
    enable_background_poller: bool = True
    auto_poll_tms: bool = False
    poll_interval_seconds: int = 25
    reminder_delay_seconds: int = 300
    voice_fallback_delay_seconds: int = 600

    # Optional external LLM (always PII-masked before dispatch)
    llm_provider: str = "auto"  # auto | none | openai | gemini | anthropic
    gemini_api_key: str = ""
    google_api_key: str = ""
    llm_api_key: str = ""
    llm_model: str = "gemini-3.5-flash-lite"
    gemini_tts_model: str = "gemini-3.8-flash-lite-tts"

    # Unit economics (INR)
    whatsapp_session_cost_inr: float = 0.78
    voice_call_cost_inr: float = 1.80
    avg_rto_cost_inr: float = 175.0

    @property
    def effective_llm_provider(self) -> str:
        """Resolve active LLM provider while honoring explicit opt-out ('none')."""
        prov = (self.llm_provider or "auto").lower().strip()
        if prov == "none":
            return "none"
        if prov in {"gemini", "openai", "anthropic"}:
            return prov
        # Auto mode selects Gemini when GEMINI_API_KEY / GOOGLE_API_KEY / LLM_API_KEY is supplied
        if self.effective_llm_api_key:
            return "gemini"
        return "none"

    @property
    def effective_llm_api_key(self) -> str:
        """Resolve API key preferring GEMINI_API_KEY / GOOGLE_API_KEY for Gemini."""
        prov = (self.llm_provider or "auto").lower().strip()
        if prov in {"openai", "anthropic"}:
            return self.llm_api_key.strip()
        return (self.gemini_api_key or self.google_api_key or self.llm_api_key or "").strip()


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()


def now_utc_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format with Z suffix."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def get_ist_today() -> date:
    """Return today's date in India Standard Time (IST)."""
    return datetime.now(IST).date()
