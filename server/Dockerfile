# Brixine plan API for Render. Build from the repo root:
#   docker build -f server/Dockerfile -t brixine-plan-api .

# ---- 1. DWG -> DXF converter: GNU LibreDWG, built from the signed release ----------------------
FROM python:3.14-slim AS libredwg
ARG LIBREDWG_VERSION=0.15
# sha256 of libredwg-0.15.tar.xz, whose GPG signature checks out against the maintainer's key (Reini Urban, B8C28866AB27A7A2)
ARG LIBREDWG_SHA256=0be320387464f1ef272cd0fdfe89ef3cebe2f9e01de53371a98e4baf6e7784ac
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config curl ca-certificates xz-utils \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL "https://ftp.gnu.org/gnu/libredwg/libredwg-${LIBREDWG_VERSION}.tar.xz" -o /tmp/libredwg.tar.xz \
 && echo "${LIBREDWG_SHA256}  /tmp/libredwg.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/libredwg.tar.xz -C /tmp \
 && cd "/tmp/libredwg-${LIBREDWG_VERSION}" \
 && ./configure --prefix=/opt/libredwg --disable-bindings --disable-docs MAKEINFO=true CFLAGS="-O1 -g0" \
 && make -j2 MAKEINFO=true \
 && make install MAKEINFO=true \
 && LD_LIBRARY_PATH=/opt/libredwg/lib /opt/libredwg/bin/dwg2dxf --version

# ---- 2. The API ------------------------------------------------------------------------------
FROM python:3.14-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 \
    LD_LIBRARY_PATH=/opt/libredwg/lib LIBREDWG_DWG2DXF=/opt/libredwg/bin/dwg2dxf
COPY --from=libredwg /opt/libredwg /opt/libredwg
WORKDIR /app
COPY server/requirements.txt server/requirements.txt
RUN pip install -r server/requirements.txt
COPY server/brixine server/brixine
COPY server/wsgi.py server/gunicorn.conf.py server/
COPY fixtures/mock fixtures/mock
RUN useradd --create-home --uid 10001 brixine && chown -R brixine /app
USER brixine
EXPOSE 10000
RUN "$LIBREDWG_DWG2DXF" --version && gunicorn --check-config -c /app/server/gunicorn.conf.py --chdir /app/server wsgi:application
CMD ["gunicorn", "-c", "/app/server/gunicorn.conf.py", "--chdir", "/app/server", "wsgi:application"]
