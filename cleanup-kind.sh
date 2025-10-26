#!/bin/bash

set -e

CLUSTER_NAME="srg20-cluster"

echo "╔═══════════════════════════════════════════════════════════╗"
echo "║        Cleaning up Kind Cluster                           ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo ""

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo "Deleting kind cluster: ${CLUSTER_NAME}"

if kind get clusters 2>/dev/null | grep -q "^${CLUSTER_NAME}$"; then
    kind delete cluster --name ${CLUSTER_NAME}
    echo -e "${GREEN}✓ Cluster deleted${NC}"
else
    echo -e "${YELLOW}Cluster ${CLUSTER_NAME} not found${NC}"
fi

# Clean up docker images
echo ""
echo "Cleaning up Docker images..."
docker rmi srg20-api:latest 2>/dev/null && echo -e "${GREEN}✓ Docker image removed${NC}" || echo -e "${YELLOW}Docker image not found${NC}"

echo ""
echo -e "${GREEN}Cleanup complete!${NC}"
echo ""
echo "To redeploy, run: ./deploy-to-kind.sh"
echo ""
