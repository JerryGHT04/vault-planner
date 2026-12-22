# Behind a slow or blocked Docker Hub / PyPI:  --build-arg BASE=<mirror>/library/python:3.12-slim --build-arg PIP_INDEX=<mirror>
ARG BASE=python:3.12-slim
FROM ${BASE}
ARG PIP_INDEX=https://pypi.org/simple
WORKDIR /src
COPY pyproject.toml README.md LICENSE ./
COPY src ./src
RUN pip install --no-cache-dir -i ${PIP_INDEX} .
ENV VAULT_ROOT=/vault VAULT_DATA=/data VAULT_CACHE=/cache PYTHONUNBUFFERED=1
EXPOSE 8765
CMD ["vault-planner", "--host", "0.0.0.0", "--no-browser", "--prebuild"]
