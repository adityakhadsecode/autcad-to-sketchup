from functools import lru_cache

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="CAD_PROCESSOR_")

    # No default on purpose: the service refuses to start without a shared secret.
    secret: SecretStr = Field(min_length=24)
    max_upload_bytes: int = 50 * 1024 * 1024
    max_entities: int = 250_000
    parse_timeout_seconds: float = 120.0
    memory_limit_mb: int = 2048
    max_concurrent_jobs: int = 2


@lru_cache
def get_settings() -> Settings:
    return Settings()
