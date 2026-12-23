FROM ghcr.io/astral-sh/uv:0.11-python3.13-trixie-slim AS build
WORKDIR /srv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev

FROM python:3.13-slim-trixie
WORKDIR /srv
COPY --from=build /srv/.venv .venv
COPY app app
RUN useradd --system --no-create-home cad
USER cad
ENV PATH=/srv/.venv/bin:$PATH PYTHONUNBUFFERED=1
EXPOSE 8000
# CAD_PROCESSOR_SECRET must be provided at run time.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
