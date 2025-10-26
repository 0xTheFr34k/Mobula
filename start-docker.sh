#!/bin/bash

set -e

echo "╔═══════════════════════════════════════════════════════════╗"
echo "║        Starting SRG20 API with Docker Compose             ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo ""

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Check if docker-compose.yml exists
if [ ! -f "docker-compose.yml" ]; then
    echo -e "${RED}✗ Error: docker-compose.yml not found${NC}"
    exit 1
fi

# Check if docker is running
if ! docker info &> /dev/null; then
    echo -e "${RED}✗ Error: Docker is not running${NC}"
    echo "Please start Docker Desktop and try again."
    exit 1
fi

echo -e "${GREEN}✓ Docker is running${NC}"
echo ""

# Check if .env file exists
if [ ! -f ".env" ]; then
    echo -e "${YELLOW}⚠ Warning: .env file not found${NC}"
    echo "Creating .env from .env.example..."
    if [ -f ".env.example" ]; then
        cp .env.example .env
        echo -e "${GREEN}✓ .env file created${NC}"
        echo -e "${YELLOW}Please update .env with your API keys${NC}"
    else
        echo -e "${RED}✗ Error: .env.example not found${NC}"
        exit 1
    fi
    echo ""
fi

# Stop any existing containers
echo -e "${BLUE}Step 1/4: Stopping existing containers...${NC}"
docker-compose down 2>/dev/null || true
echo -e "${GREEN}✓ Existing containers stopped${NC}"
echo ""

# Build the images
echo -e "${BLUE}Step 2/4: Building Docker images...${NC}"
docker-compose build --no-cache
echo -e "${GREEN}✓ Images built${NC}"
echo ""

# Start the services
echo -e "${BLUE}Step 3/4: Starting services...${NC}"
docker-compose up -d
echo -e "${GREEN}✓ Services started${NC}"
echo ""

# Wait for services to be healthy
echo -e "${BLUE}Step 4/4: Waiting for services to be ready...${NC}"
echo "This may take 30-60 seconds..."

# Wait for Redis
echo -n "Waiting for Redis... "
timeout=30
while [ $timeout -gt 0 ]; do
    if docker-compose exec -T redis redis-cli ping &> /dev/null; then
        echo -e "${GREEN}✓${NC}"
        break
    fi
    sleep 1
    ((timeout--))
done

if [ $timeout -eq 0 ]; then
    echo -e "${RED}✗ Timeout${NC}"
fi

# Wait for API
echo -n "Waiting for API... "
timeout=60
while [ $timeout -gt 0 ]; do
    if curl -s http://localhost:3000/health &> /dev/null; then
        echo -e "${GREEN}✓${NC}"
        break
    fi
    sleep 1
    ((timeout--))
done

if [ $timeout -eq 0 ]; then
    echo -e "${YELLOW}⚠ API not responding yet${NC}"
    echo "It may still be starting up. Check logs with: docker-compose logs -f api"
fi

echo ""
echo "╔═══════════════════════════════════════════════════════════╗"
echo "║              Services Started Successfully! 🎉            ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo ""

# Show running containers
echo -e "${GREEN}Running Containers:${NC}"
docker-compose ps
echo ""

# Show service info
echo -e "${GREEN}Application URLs:${NC}"
echo "  API:    http://localhost:3000"
echo "  Health: http://localhost:3000/health"
echo "  Redis:  localhost:6379"
echo ""

# Test health endpoint
echo -e "${GREEN}Testing Health Endpoint:${NC}"
if curl -s http://localhost:3000/health > /dev/null 2>&1; then
    echo -e "${GREEN}✓ API is responding!${NC}"
    curl -s http://localhost:3000/health | jq '.' 2>/dev/null || curl -s http://localhost:3000/health
else
    echo -e "${YELLOW}⚠ API not responding yet${NC}"
    echo "Check logs with: docker-compose logs -f api"
fi

echo ""
echo -e "${GREEN}Useful Commands:${NC}"
echo "  View logs:       docker-compose logs -f"
echo "  View API logs:   docker-compose logs -f api"
echo "  View Redis logs: docker-compose logs -f redis"
echo "  Stop services:   docker-compose down"
echo "  Restart API:     docker-compose restart api"
echo "  Shell into API:  docker-compose exec api /bin/sh"
echo ""

echo -e "${GREEN}Testing the API:${NC}"
echo "  curl http://localhost:3000/health"
echo "  curl 'http://localhost:3000/api/srg20/bsc/0x43C3EBaFdF32909aC60E80ee34aE46637E743d65?page=1&limit=10'"
echo ""

# Follow logs if requested
if [ "$1" = "-f" ] || [ "$1" = "--follow" ]; then
    echo "Following logs (Ctrl+C to stop)..."
    echo ""
    docker-compose logs -f
fi
