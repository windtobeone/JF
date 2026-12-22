# syntax=docker/dockerfile:1
FROM python:3.12-slim

ARG PIP_INDEX_URL=""
ARG APP_VERSION="1.3.0"

LABEL org.opencontainers.image.title="JF Inspection Logbook" \
      org.opencontainers.image.description="Online Server Room Inspection Logbook (FastAPI + SQLite + Web Admin HIG)" \
      org.opencontainers.image.version="${APP_VERSION}"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=Asia/Shanghai \
    JF_HOST=0.0.0.0 \
    JF_PORT=8080 \
    JF_DATA_DIR=/app/data

# Install tzdata so local timezone (default Asia/Shanghai) matches calendar logic
RUN set -eux; \
    DEBIAN_FRONTEND=noninteractive apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tzdata; \
    ln -snf "/usr/share/zoneinfo/${TZ}" /etc/localtime; \
    echo "${TZ}" > /etc/timezone; \
    rm -rf /var/lib/apt/lists/*

# Create non-root runtime user
RUN groupadd -g 1000 jf && useradd -u 1000 -g 1000 -m -s /usr/sbin/nologin jf

WORKDIR /app

# Install pinned Python dependencies
COPY requirements.lock /app/requirements.lock
RUN set -eux; \
    if [ -n "${PIP_INDEX_URL}" ]; then \
      pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" -r /app/requirements.lock; \
    else \
      pip install --no-cache-dir -r /app/requirements.lock; \
    fi

# Copy runtime application files only (zero non-runtime HIG/dev files)
COPY backend/ /app/backend/
COPY frontend/ /app/frontend/
COPY hig/styles/ /app/hig/styles/
COPY hig/tokens/hig-tokens.css /app/hig/tokens/hig-tokens.css
COPY deploy/docker-entrypoint.py /app/docker-entrypoint.py

RUN mkdir -p /app/data/uploads \
    && chown -R jf:jf /app \
    && chmod 700 /app/data /app/data/uploads \
    && chmod 755 /app/docker-entrypoint.py

EXPOSE 8080
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["python", "-c", "import os, urllib.request; p=os.getenv('JF_PORT','8080'); urllib.request.urlopen(f'http://127.0.0.1:{p}/api/health', timeout=4).read()"]

ENTRYPOINT ["python", "/app/docker-entrypoint.py"]

