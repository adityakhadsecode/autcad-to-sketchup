from functools import lru_cache

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="CAD_PROCESSOR_")

    # No default on purpose: the service refuses to start without a shared secret.
    secret: SecretStr = Field(min_length=24)
    max_upload_bytes: int = 50 * 1024 * 1024
    max_entities: int = 250_000
    #: A drawing after parsing is larger than the file it came from.
    max_ir_bytes: int = 200 * 1024 * 1024
    max_model_bytes: int = 10 * 1024 * 1024
    max_options_bytes: int = 2 * 1024 * 1024
    parse_timeout_seconds: float = 120.0
    detect_timeout_seconds: float = 60.0
    resolve_timeout_seconds: float = 20.0
    build_timeout_seconds: float = 60.0
    memory_limit_mb: int = 2048
    max_concurrent_jobs: int = 2
    #: Checks of an edited model are short and someone waits for them, so they have their own slots.
    max_concurrent_checks: int = 4


@lru_cache
def get_settings() -> Settings:
    return Settings()
