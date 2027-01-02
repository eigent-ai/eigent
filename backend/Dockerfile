# syntax=docker/dockerfile:1

# Runs the Brain with no window. Build from the repository root:
#
#   docker build -f backend/Dockerfile -t eigent-brain .
#
# Every setting comes from the environment (see backend/README.md), and all
# state is written under /data.

FROM ghcr.io/astral-sh/uv:python3.11-bookworm-slim AS build

WORKDIR /app/backend

# Compilers and git stay in this stage: they are only needed for dependencies
# that have no prebuilt package.
RUN apt-get update -o Acquire::Retries=3 \
    && apt-get install -y --no-install-recommends build-essential git \
    && rm -rf /var/lib/apt/lists/*

ENV UV_COMPILE_BYTECODE=0 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

COPY backend/pyproject.toml backend/uv.lock ./

RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project


FROM ghcr.io/astral-sh/uv:python3.11-bookworm-slim

# git: a Space folder is kept under Git. curl: the health check below.
RUN apt-get update -o Acquire::Retries=3 \
    && apt-get install -y --no-install-recommends ca-certificates curl git \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --home-dir /data eigent

WORKDIR /app/backend

COPY --from=build /app/backend/.venv /app/backend/.venv
COPY backend/ /app/backend/

# The Brain writes its process id here; everything else goes under /data.
RUN mkdir -p /app/backend/runtime && chown eigent /app/backend/runtime

# HOME is the one folder that holds state: the Brain keeps it in ~/.eigent.
# Listening on every address needs EIGENT_BRAIN_ACCESS_TOKEN at run time;
# without it the Brain refuses to start.
ENV PATH="/app/backend/.venv/bin:$PATH" \
    HOME=/data \
    EIGENT_SPACE_ROOT=/data \
    EIGENT_SPACE_FOLDERS=true \
    PYTHONUNBUFFERED=1 \
    EIGENT_BRAIN_HOST=0.0.0.0 \
    EIGENT_BRAIN_PORT=5001

USER eigent

VOLUME ["/data"]

EXPOSE 5001

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${EIGENT_BRAIN_PORT}/health" || exit 1

CMD ["python", "main.py"]
