#!/usr/bin/env bash
set -euo pipefail

# Switch to repo root so the Docker build context includes frontend and backend sources
root_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root_dir"

# Read name and version from package.json
name="$(node -p "require('./package.json').name")"
version="$(node -p "require('./package.json').version")"

image_tag="${IMAGE_TAG:-${name}:${version}}"

echo "Building Docker image ${image_tag}..."
docker build -f docker/Dockerfile -t "${image_tag}" "$@" .

echo "Built ${image_tag}"
