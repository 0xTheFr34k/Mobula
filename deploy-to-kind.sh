#!/bin/bash

set -e

echo "╔═══════════════════════════════════════════════════════════╗"
echo "║     Deploy SRG20 API to Kind Kubernetes Cluster           ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo ""

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Check if kind is installed
if ! command -v kind &> /dev/null; then
    echo -e "${RED}✗ Error: kind is not installed${NC}"
    echo ""
    echo "Install kind:"
    echo "  macOS:   brew install kind"
    echo "  Linux:   curl -Lo ./kind https://kind.sigs.k8s.io/dl/v0.20.0/kind-linux-amd64 && chmod +x ./kind && sudo mv ./kind /usr/local/bin/"
    echo "  Windows: choco install kind"
    echo ""
    echo "Or visit: https://kind.sigs.k8s.io/docs/user/quick-start/#installation"
    exit 1
fi

# Check if kubectl is installed
if ! command -v kubectl &> /dev/null; then
    echo -e "${RED}✗ Error: kubectl is not installed${NC}"
    echo ""
    echo "Install kubectl:"
    echo "  macOS:   brew install kubectl"
    echo "  Linux:   curl -LO https://dl.k8s.io/release/\$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
    echo "  Windows: choco install kubernetes-cli"
    echo ""
    echo "Or visit: https://kubernetes.io/docs/tasks/tools/"
    exit 1
fi

# Check if docker is running
if ! docker info &> /dev/null; then
    echo -e "${RED}✗ Error: Docker is not running${NC}"
    echo "Please start Docker Desktop and try again."
    exit 1
fi

echo -e "${GREEN}✓ All prerequisites installed${NC}"
echo ""

# Configuration
CLUSTER_NAME="srg20-cluster"

# Step 1: Create kind cluster
echo -e "${BLUE}Step 1/6: Creating kind cluster...${NC}"

if kind get clusters 2>/dev/null | grep -q "^${CLUSTER_NAME}$"; then
    echo -e "${YELLOW}Cluster ${CLUSTER_NAME} already exists.${NC}"
    read -p "Delete and recreate? (y/N): " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        echo "Deleting existing cluster..."
        kind delete cluster --name ${CLUSTER_NAME}
    else
        echo "Using existing cluster."
    fi
fi

if ! kind get clusters 2>/dev/null | grep -q "^${CLUSTER_NAME}$"; then
    cat <<EOF | kind create cluster --name ${CLUSTER_NAME} --config=-
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
  kubeadmConfigPatches:
  - |
    kind: InitConfiguration
    nodeRegistration:
      kubeletExtraArgs:
        node-labels: "ingress-ready=true"
  extraPortMappings:
  - containerPort: 80
    hostPort: 8080
    protocol: TCP
  - containerPort: 443
    hostPort: 8443
    protocol: TCP
  - containerPort: 30000
    hostPort: 3000
    protocol: TCP
- role: worker
- role: worker
EOF
fi

echo -e "${GREEN}✓ Kind cluster ready${NC}"
echo ""

# Step 2: Build Docker image
echo -e "${BLUE}Step 2/6: Building Docker image...${NC}"
docker build -t srg20-api:latest . --quiet
echo -e "${GREEN}✓ Docker image built${NC}"
echo ""

# Step 3: Load image into kind
echo -e "${BLUE}Step 3/6: Loading image into kind cluster...${NC}"
kind load docker-image srg20-api:latest --name ${CLUSTER_NAME}
echo -e "${GREEN}✓ Image loaded into cluster${NC}"
echo ""

# Step 4: Install NGINX Ingress Controller
echo -e "${BLUE}Step 4/6: Installing NGINX Ingress Controller...${NC}"
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml > /dev/null 2>&1

echo "Waiting for ingress controller to be ready..."
kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=90s > /dev/null 2>&1

echo -e "${GREEN}✓ Ingress controller installed${NC}"
echo ""

# Step 5: Deploy application
echo -e "${BLUE}Step 5/6: Deploying application...${NC}"

kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/persistent-volumes.yaml
kubectl apply -f k8s/configmap.yaml
kubectl apply -f k8s/secret.yaml
kubectl apply -f k8s/redis-deployment.yaml

echo "Waiting for Redis to be ready..."
kubectl wait --namespace srg20-api \
  --for=condition=ready pod \
  --selector=app=redis \
  --timeout=120s > /dev/null 2>&1

kubectl apply -f k8s/api-deployment.yaml
kubectl apply -f k8s/ingress.yaml

echo "Waiting for API to be ready..."
kubectl wait --namespace srg20-api \
  --for=condition=ready pod \
  --selector=app=srg20-api \
  --timeout=120s > /dev/null 2>&1

echo -e "${GREEN}✓ Application deployed${NC}"
echo ""

# Step 6: Display information
echo -e "${BLUE}Step 6/6: Testing deployment...${NC}"
sleep 5

# Get service URL
SERVICE_PORT=$(kubectl get svc -n srg20-api srg20-api-service -o jsonpath='{.spec.ports[0].nodePort}' 2>/dev/null || echo "8080")

echo ""
echo "╔═══════════════════════════════════════════════════════════╗"
echo "║              Deployment Successful! 🎉                    ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo ""
echo -e "${GREEN}Cluster Information:${NC}"
echo "  Name: ${CLUSTER_NAME}"
echo "  Nodes: $(kubectl get nodes --no-headers | wc -l | tr -d ' ')"
echo "  Namespace: srg20-api"
echo ""
echo -e "${GREEN}Application URLs:${NC}"
echo "  API (Ingress): http://localhost:8080"
echo "  API (Direct):  http://localhost:3000"
echo "  Health (Ingress): http://localhost:8080/health"
echo "  Health (Direct):  http://localhost:3000/health"
echo ""
echo -e "${GREEN}Deployed Resources:${NC}"
kubectl get all -n srg20-api
echo ""
echo -e "${GREEN}Testing Health Endpoint:${NC}"
sleep 2
if curl -s http://localhost:3000/health > /dev/null 2>&1; then
    echo -e "${GREEN}✓ API is responding on port 3000!${NC}"
    curl -s http://localhost:3000/health | jq '.' 2>/dev/null || curl -s http://localhost:3000/health
elif curl -s http://localhost:8080/health > /dev/null 2>&1; then
    echo -e "${GREEN}✓ API is responding on port 8080 (via Ingress)!${NC}"
    curl -s http://localhost:8080/health | jq '.' 2>/dev/null || curl -s http://localhost:8080/health
else
    echo -e "${YELLOW}⚠ API not responding yet. It may still be starting up.${NC}"
    echo "Run this command to check logs:"
    echo "  kubectl logs -n srg20-api -l app=srg20-api -f"
fi
echo ""
echo -e "${GREEN}Useful Commands:${NC}"
echo "  View pods:        kubectl get pods -n srg20-api"
echo "  View services:    kubectl get svc -n srg20-api"
echo "  View logs:        kubectl logs -n srg20-api -l app=srg20-api -f"
echo "  Scale API:        kubectl scale deployment srg20-api -n srg20-api --replicas=3"
echo "  Delete cluster:   kind delete cluster --name ${CLUSTER_NAME}"
echo ""
echo -e "${GREEN}Testing the API:${NC}"
echo "  # Via Ingress (port 8080):"
echo "  curl http://localhost:8080/health"
echo "  curl 'http://localhost:8080/api/srg20/bsc/0x43C3EBaFdF32909aC60E80ee34aE46637E743d65?page=1&limit=10'"
echo ""
echo "  # Direct to Service (port 3000):"
echo "  curl http://localhost:3000/health"
echo "  curl 'http://localhost:3000/api/srg20/bsc/0x43C3EBaFdF32909aC60E80ee34aE46637E743d65?page=1&limit=10'"
echo ""
echo -e "${BLUE}Access Dashboard:${NC}"
echo "  kubectl proxy"
echo "  Then visit: http://localhost:8001/api/v1/namespaces/kubernetes-dashboard/services/https:kubernetes-dashboard:/proxy/"
echo ""
