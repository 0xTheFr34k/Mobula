#!/bin/bash

set -e

echo "╔═══════════════════════════════════════════════════════════╗"
echo "║        Stopping SRG20 API Docker Compose                  ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo ""

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

# Check if docker-compose.yml exists
if [ ! -f "docker-compose.yml" ]; then
    echo -e "${RED}✗ Error: docker-compose.yml not found${NC}"
    exit 1
fi

# Check if containers are running
if ! docker-compose ps | grep -q "Up"; then
    echo -e "${YELLOW}No running containers found${NC}"
    exit 0
fi

echo "Stopping containers..."
docker-compose down

echo ""
echo -e "${GREEN}✓ All containers stopped${NC}"
echo ""

# Offer to remove volumes
read -p "Remove volumes (Redis data)? (y/N): " -n 1 -r
echo
if [[ $REPLY =~ ^[Yy]$ ]]; then
    docker-compose down -v
    echo -e "${GREEN}✓ Volumes removed${NC}"
fi

echo ""
echo "To start again, run: ./start-docker.sh"
echo ""
