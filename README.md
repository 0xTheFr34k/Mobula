# SRG20 

A REST API that retrieves hourly historical market indicators for SRG20 tokens from genesis to now. Because of The Graph subgraphs are unavailable, this implementation uses on-chain data fetched via Bitquery API and blockchain RPC.

## Quick Start

### Prerequisites

- Docker Desktop
- kubectl & kind for Kubernetes


### 1. Docker Compose

```bash
# Start everything (Redis + API)
./start-docker.sh

# Test the API
curl http://localhost:3000/health
curl "http://localhost:3000/api/srg20/bsc/0x43C3EBaFdF32909aC60E80ee34aE46637E743d65?page=1&limit=10"

# View logs
docker-compose logs -f api

# Stop everything
./stop-docker.sh
```

### 2. Kubernetes

```bash
# Deploy to kind cluster (3-5 minutes)
./deploy-to-kind.sh

# Test via Ingress (port 8080)
curl http://localhost:8080/health

# Test direct (port 3000)
curl http://localhost:3000/health

# Cleanup
./cleanup-kind.sh
```

## API Endpoints

### Market Data (Paginated)

```bash
# Get all market indicators (price, volume, liquidity)
GET /api/srg20/:chain/:address?page=1&limit=10

# Example
curl "http://localhost:3000/api/srg20/bsc/0x43C3EBaFdF32909aC60E80ee34aE46637E743d65?page=1&limit=10"
```

**Response:**
```json
{
  "chain": "bsc",
  "address": "0x43C3...",
  "currency": "BNB",
  "pagination": {
    "page": 1,
    "limit": 10,
    "total": 21021,
    "totalPages": 2103,
    "hasNext": true,
    "hasPrev": false
  },
  "priceHistory": [
    {
      "timestamp": 1721811516,
      "timestampISO": "2025-07-24T07:58:36.000Z",
      "price": "8815649.672356677799043279"
    }
  ],
  "volumeHistory": [...],
  "liquidityHistory": [...]
}
```

### Price History Only

```bash
GET /api/srg20/:chain/:address/price?page=1&limit=10

# Example
curl "http://localhost:3000/api/srg20/bsc/0x43C3EBaFdF32909aC60E80ee34aE46637E743d65/price?page=1"
```

### Volume History Only

```bash
GET /api/srg20/:chain/:address/volume?page=1&limit=10
```

### Liquidity History Only

```bash
GET /api/srg20/:chain/:address/liquidity?page=1&limit=10
```

### Health Check

```bash
GET /health

# Response
{
  "status": "ok",
  "redis": {
    "connected": true,
    "host": "localhost",
    "port": 6379
  },
  "uptime": 123.456,
  "timestamp": "2025-10-26T..."
}
```

### Database Management

```bash
# Get all stored tokens
GET /api/database/tokens

# Get stored data for specific token
GET /api/database/:chain/:address

# Get cache statistics
GET /api/cache/stats

# Clear cache for specific token
DELETE /api/cache/:chain/:address
```

## Configuration

### Environment Variables

Required variables in `.env`:

```bash
# Bitquery API (for event indexing)
BITQUERY_API_KEY=your_bitquery_api_key

# RPC Endpoints
BSC_RPC_URL=https://bsc-mainnet.infura.io/v3/YOUR_KEY
ETH_RPC_URL=https://mainnet.infura.io/v3/YOUR_KEY
ARB_RPC_URL=https://arbitrum-mainnet.infura.io/v3/YOUR_KEY

# Redis Configuration
REDIS_HOST=localhost
REDIS_PORT=6379
CACHE_TTL=3600

# API Configuration
PORT=3000
MAX_CONCURRENT_REQUESTS=10
MAX_RETRIES=3
```

### Supported Chains

| Chain | ID | RPC Required |
|-------|----|--------------| 
| BSC | `bsc` | BSC_RPC_URL |
| Ethereum | `eth` | ETH_RPC_URL |
| Arbitrum | `arb` | ARB_RPC_URL |

## Architecture

### Data Flow

```
User Request
    ↓
Check Redis Cache (1hr TTL)
    ↓
[Cache Hit] → Return Data (< 100ms)
    ↓
[Cache Miss] → Fetch from Database
    ↓
[Not in DB] → Fetch from Blockchain
    ↓
1. Bitquery API → Get all events (~5-10s)
2. RPC Calls → Get data at each block (~20-50s)
3. Aggregate by hour
4. Cache & Save to DB
    ↓
Return Paginated Data
```

### Components

```
┌─────────────────────────────────────┐
│          Express.js API             │
│  - Routes & Controllers             │
│  - Pagination Logic                 │
│  - Data Aggregation                 │
└──────────┬──────────────────────────┘
           │
    ┌──────┴──────┐
    ▼             ▼
┌────────┐   ┌──────────┐
│ Redis  │   │  RPC     │
│ Cache  │   │ Provider │
│ (1hr)  │   │ (Infura) │
└────────┘   └──────┬───┘
                    │
              ┌─────▼──────┐
              │  Bitquery  │
              │    V2      │
              └────────────┘
```

## Docker Deployment

### Docker Compose Structure

```yaml
services:
  redis:    # Cache layer
  api:      # Express.js application
```

### Management Scripts

```bash
# Start all services
./start-docker.sh         # Full rebuild + start
./start-docker.sh -f      # Start + follow logs

# Restart services
./restart-docker.sh       # Quick restart (no rebuild)

# Stop services
./stop-docker.sh          # Stop (keeps volumes)
./stop-docker.sh          # Prompts to remove volumes
```

### Docker Commands

```bash
# View logs
docker-compose logs -f api
docker-compose logs -f redis

# Shell into containers
docker-compose exec api /bin/sh
docker-compose exec redis redis-cli

# Restart individual service
docker-compose restart api

# View running containers
docker-compose ps

# Remove everything
docker-compose down -v
```

## Kubernetes Deployment

### Cluster Architecture

```
┌─── Kind Cluster (3 nodes) ─────────┐
│                                    │
│  Control Plane + 2 Worker Nodes   │
│                                    │
│  Namespace: srg20-api              │
│  ┌─────────────────────────────┐  │
│  │  Redis (1 replica)          │  │
│  │  - 5GB PVC                  │  │
│  │  - Port: 6379               │  │
│  └─────────────────────────────┘  │
│                                    │
│  ┌─────────────────────────────┐  │
│  │  API (2 replicas)           │  │
│  │  - Load Balanced            │  │
│  │  - Auto-restart on failure  │  │
│  │  - Resource limits          │  │
│  └─────────────────────────────┘  │
│           ↓                        │
│  ┌─────────────────────────────┐  │
│  │  NGINX Ingress Controller   │  │
│  └─────────────────────────────┘  │
└────────────────────────────────────┘
         ↓
   localhost:8080 (Ingress)
   localhost:3000 (Direct)
```

### Kubernetes Resources

| Resource | Replicas | Storage | Ports |
|----------|----------|---------|-------|
| Redis | 1 | 5GB PVC | 6379 |
| API | 2 | - | 3000 |
| Ingress | - | - | 80, 443 |

### Deployment Scripts

```bash
# Deploy to kind
./deploy-to-kind.sh       # Creates cluster + deploys app

# Cleanup
./cleanup-kind.sh         # Deletes cluster + images
```




## Performance

### Caching Strategy

- **First Request**: 30-60 seconds (fetches all historical data)
- **Cached Requests**: < 100ms
- **Cache Duration**: 1 hour (configurable)
- **Pagination**: Instant (from cached data)

### Optimization Tips

1. **Use Pagination**: Request only needed data
2. **Cache Hit Rate**: Monitor `/api/cache/stats`
3. **Concurrent Requests**: Adjust `MAX_CONCURRENT_REQUESTS`
4. **Kubernetes Scaling**: Scale pods based on load

### Example Performance

```bash
# First request (no cache)
time curl "http://localhost:3000/api/srg20/bsc/0x43C3.../price?page=1"
# real    0m45.234s

# Second request (cached)
time curl "http://localhost:3000/api/srg20/bsc/0x43C3.../price?page=1"
# real    0m0.087s
```

## Testing

### Health Check

```bash
# Local
curl http://localhost:3000/health

# Docker
curl http://localhost:3000/health

# Kubernetes (Ingress)
curl http://localhost:8080/health

# Kubernetes (Direct)
curl http://localhost:3000/health
```

### API Endpoints

```bash
# Test token
TOKEN="0x43C3EBaFdF32909aC60E80ee34aE46637E743d65"

# Get first page
curl "http://localhost:3000/api/srg20/bsc/${TOKEN}?page=1&limit=10"

# Get specific page
curl "http://localhost:3000/api/srg20/bsc/${TOKEN}?page=5&limit=20"

# Price history
curl "http://localhost:3000/api/srg20/bsc/${TOKEN}/price?page=1"

# Volume history
curl "http://localhost:3000/api/srg20/bsc/${TOKEN}/volume?page=1"

# Liquidity history
curl "http://localhost:3000/api/srg20/bsc/${TOKEN}/liquidity?page=1"
```

## Project Structure

```
Mobula-Test/
├── server.js                 # Main Express application
├── package.json             # Node.js dependencies
├── .env                     # Environment variables (DO NOT COMMIT)
├── .env.example             # Example environment file
├── Dockerfile               # Docker image definition
├── docker-compose.yml       # Docker Compose configuration
├── .dockerignore           # Docker build exclusions
│
├── k8s/                    # Kubernetes manifests
│   ├── namespace.yaml      # Namespace definition
│   ├── configmap.yaml      # Non-sensitive config
│   ├── secret.yaml         # API keys & secrets
│   ├── persistent-volumes.yaml  # Storage claims
│   ├── redis-deployment.yaml    # Redis deployment
│   ├── api-deployment.yaml      # API deployment
│   └── ingress.yaml        # Ingress routing
│
├── start-docker.sh         # Start Docker Compose
├── stop-docker.sh          # Stop Docker Compose
├── restart-docker.sh       # Restart Docker services
├── deploy-to-kind.sh       # Deploy to Kubernetes
├── cleanup-kind.sh         # Cleanup Kubernetes
│
├── README.md               
```