FROM python:3.13-slim AS build
ENV PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /build
COPY requirements.txt .
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN python -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir --index-url "$PIP_INDEX_URL" -r requirements.txt

FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PATH="/opt/venv/bin:$PATH"
WORKDIR /app
COPY --from=build /opt/venv /opt/venv
COPY alembic.ini .
COPY alembic ./alembic
COPY markit ./markit
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn", "markit.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers"]
