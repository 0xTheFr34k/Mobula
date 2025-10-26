require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { ethers } = require('ethers');
const redis = require('redis');

const app = express();
const PORT = process.env.PORT || 3000;

// Redis Configuration
const REDIS_HOST = process.env.REDIS_HOST || 'localhost';
const REDIS_PORT = process.env.REDIS_PORT || 6379;
const CACHE_TTL = parseInt(process.env.CACHE_TTL || '3600'); // 1 hour default

// Create Redis client
let redisClient;
let isRedisConnected = false;

async function initRedis() {
  try {
    redisClient = redis.createClient({
      socket: {
        host: REDIS_HOST,
        port: REDIS_PORT,
        reconnectStrategy: (retries) => {
          if (retries > 10) {
            console.error('Redis: Too many reconnection attempts');
            return new Error('Too many retries');
          }
          return retries * 100;
        }
      }
    });

    redisClient.on('error', (err) => {
      console.error('Redis Error:', err.message);
      isRedisConnected = false;
    });

    redisClient.on('connect', () => {
      console.log('Redis: Connecting...');
    });

    redisClient.on('ready', () => {
      console.log('Redis: Connected and ready');
      isRedisConnected = true;
    });

    redisClient.on('reconnecting', () => {
      console.log('Redis: Reconnecting...');
    });

    await redisClient.connect();
  } catch (error) {
    console.error('Redis initialization failed:', error.message);
    console.log('WARNING: Running without Redis cache');
    isRedisConnected = false;
  }
}

// Initialize Redis
initRedis();

// Middleware
app.use(cors());
app.use(express.json());

// Configuration from environment variables
const BITQUERY_API_KEY = process.env.BITQUERY_API_KEY;
const MAX_CONCURRENT_REQUESTS = parseInt(process.env.MAX_CONCURRENT_REQUESTS || '10');
const MAX_RETRIES = parseInt(process.env.MAX_RETRIES || '3');

const RPC_URLS = {
  'bsc': process.env.BSC_RPC_URL,
  'eth': process.env.ETH_RPC_URL,
  'arb': process.env.ARB_RPC_URL
};

// Validate required environment variables
if (!BITQUERY_API_KEY) {
  console.error('ERROR: BITQUERY_API_KEY is not set in environment variables');
  process.exit(1);
}

if (!RPC_URLS.bsc || !RPC_URLS.eth || !RPC_URLS.arb) {
  console.error('ERROR: RPC URLs are not set in environment variables');
  process.exit(1);
}

// SRG20 ABI (only methods we need)
const SRG20ABI = [
  {
    "inputs": [],
    "name": "getLiquidity",
    "outputs": [{ "internalType": "uint256", "name": "", "type": "uint256" }],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "getSRGPrice",
    "outputs": [{ "internalType": "uint256", "name": "", "type": "uint256" }],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "totalVolume",
    "outputs": [{ "internalType": "uint256", "name": "", "type": "uint256" }],
    "stateMutability": "view",
    "type": "function"
  }
];

// Provider cache
const providers = {};

// Redis Helper Functions
async function getCachedData(key) {
  if (!isRedisConnected) return null;
  
  try {
    const data = await redisClient.get(key);
    if (data) {
      console.log(`Cache HIT: ${key}`);
      return JSON.parse(data);
    }
    console.log(`Cache MISS: ${key}`);
    return null;
  } catch (error) {
    console.error('Redis GET error:', error.message);
    return null;
  }
}

async function setCachedData(key, data, ttl = CACHE_TTL) {
  if (!isRedisConnected) return false;
  
  try {
    await redisClient.setEx(key, ttl, JSON.stringify(data));
    console.log(`Cached: ${key} (TTL: ${ttl}s)`);
    return true;
  } catch (error) {
    console.error('Redis SET error:', error.message);
    return false;
  }
}

async function saveToDatabase(chain, address, data) {
  if (!isRedisConnected) return false;
  
  try {
    const dbKey = `db:${chain}:${address}`;
    const timestamp = Date.now();
    
    // Store complete dataset with metadata
    const dbEntry = {
      chain,
      address,
      timestamp,
      lastUpdate: new Date().toISOString(),
      dataPoints: data.priceHistory.length,
      data
    };
    
    await redisClient.set(dbKey, JSON.stringify(dbEntry));
    
    // Add to index for listing all tokens
    await redisClient.sAdd('db:tokens', `${chain}:${address}`);
    
    console.log(`Saved to database: ${chain}:${address}`);
    return true;
  } catch (error) {
    console.error('Redis database save error:', error.message);
    return false;
  }
}

async function getFromDatabase(chain, address) {
  if (!isRedisConnected) return null;
  
  try {
    const dbKey = `db:${chain}:${address}`;
    const data = await redisClient.get(dbKey);
    
    if (data) {
      console.log(`Retrieved from database: ${chain}:${address}`);
      return JSON.parse(data);
    }
    return null;
  } catch (error) {
    console.error('Redis database read error:', error.message);
    return null;
  }
}

async function getAllTokens() {
  if (!isRedisConnected) return [];
  
  try {
    const tokens = await redisClient.sMembers('db:tokens');
    return tokens;
  } catch (error) {
    console.error('Redis list tokens error:', error.message);
    return [];
  }
}

async function getCacheStats() {
  if (!isRedisConnected) return null;
  
  try {
    const info = await redisClient.info('stats');
    const dbSize = await redisClient.dbSize();
    const memory = await redisClient.info('memory');
    
    return {
      connected: isRedisConnected,
      dbSize,
      info: info,
      memory: memory
    };
  } catch (error) {
    console.error('Redis stats error:', error.message);
    return null;
  }
}

// Helper functions
function getProvider(chain) {
  if (!providers[chain]) {
    const rpcUrl = RPC_URLS[chain];
    if (!rpcUrl) {
      throw new Error(`No RPC URL configured for chain: ${chain}`);
    }
    providers[chain] = new ethers.JsonRpcProvider(rpcUrl);
  }
  return providers[chain];
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function safeBigInt(value) {
  try {
    if (value == null) return BigInt(0);
    return BigInt(value);
  } catch (e) {
    console.error(`Error converting to BigInt:`, e);
    return BigInt(0);
  }
}

// Get contract events from Bitquery V2
async function getContractEvents(address, chain) {
  console.log('\nFetching contract events from Bitquery V2...');
  console.log(`   Chain: ${chain}`);
  console.log(`   Address: ${address}`);
  
  // Bitquery V2 network mapping
  const networkMap = {
    'eth': 'eth',
    'ethereum': 'eth',
    'bsc': 'bsc',
    'arb': 'arbitrum',
    'arbitrum': 'arbitrum'
  };
  
  const network = networkMap[chain.toLowerCase()] || chain;
  console.log(`   Network: ${network}`);
  
  const query = `
    query {
      EVM(dataset: combined, network: ${network}) {
        Events(
          where: {Log: {SmartContract: {is: "${address.toLowerCase()}"}}}
          orderBy: {ascending: Block_Number}
        ) {
          Block {
            Number
            Time
          }
        }
      }
    }
  `;

  const config = {
    method: 'post',
    maxBodyLength: Infinity,
    url: 'https://streaming.bitquery.io/graphql',
    headers: { 
      'Content-Type': 'application/json', 
      'Authorization': `Bearer ${BITQUERY_API_KEY}`
    },
    data: JSON.stringify({ query, variables: {} })
  };

  try {
    const response = await axios.request(config);
    
    if (response.data.errors) {
      console.error('Bitquery GraphQL errors:');
      console.error(JSON.stringify(response.data.errors, null, 2));
    }
    
    const events = response.data?.data?.EVM?.Events || [];
    console.log(`Found ${events.length} events`);
    
    if (events.length > 0) {
      console.log(`   First event block: ${events[0].Block.Number}`);
      console.log(`   Last event block: ${events[events.length - 1].Block.Number}`);
    }
    
    return response.data;
  } catch (error) {
    console.error('Bitquery request failed:');
    console.error(`   Error: ${error.message}`);
    if (error.response) {
      console.error(`   Status: ${error.response.status}`);
      console.error(`   Data: ${JSON.stringify(error.response.data)}`);
    }
    throw error;
  }
}

// Get block data at specific block
async function getBlockData(chain, contractAddress, blockNumber, timestamp, retryCount = 0) {
  const provider = getProvider(chain);
  const contract = new ethers.Contract(contractAddress, SRG20ABI, provider);

  try {
    const [liq, price, vol] = await Promise.all([
      contract.getLiquidity({ blockTag: blockNumber }),
      contract.getSRGPrice({ blockTag: blockNumber }),
      contract.totalVolume({ blockTag: blockNumber })
    ]);

    console.log(price, vol, liq)

    return {
      liquidity: safeBigInt(liq).toString(),
      price: safeBigInt(price).toString(),
      volume: safeBigInt(vol).toString(),
      blockNumber,
      timestamp,
      success: true
    };
  } catch (error) {
    // CALL_EXCEPTION means contract doesn't exist or reverts at this block
    if (error.code === 'CALL_EXCEPTION') {
      return {
        liquidity: '0',
        price: '0',
        volume: '0',
        blockNumber,
        timestamp,
        success: false,
        error: 'Contract not available at this block'
      };
    }
    
    // Retry for rate limits and timeouts
    if (retryCount < MAX_RETRIES) {
      await delay(1000);
      return await getBlockData(chain, contractAddress, blockNumber, timestamp, retryCount + 1);
    }
    
    return {
      liquidity: '0',
      price: '0',
      volume: '0',
      blockNumber,
      timestamp,
      success: false,
      error: error.message
    };
  }
}

// Main parsing function
async function parseSrgToken(chain, address, granularity = 'h1') {
  console.log('\nStarting parseSrgToken...');
  console.log(`   Chain: ${chain}`);
  console.log(`   Address: ${address}`);
  console.log(`   Granularity: ${granularity}`);
  
  const { default: PQueue } = await import('p-queue');
  const queue = new PQueue({ concurrency: MAX_CONCURRENT_REQUESTS });
  
  console.log('p-queue loaded');
  
  // Get contract events
  const eventsData = await getContractEvents(address, chain);
  const contractEvents = eventsData?.data?.EVM?.Events || [];
  
  console.log(`\nProcessing ${contractEvents.length} events`);
  
  if (contractEvents.length === 0) {
    console.log('WARNING: No events found, returning empty results');
    return { priceHistory: [], volumeHistory: [], liquidityHistory: [] };
  }
  
  // Get unique blocks
  let prevBlock = 0;
  const promises = [];
  
  console.log('Extracting unique blocks...');
  for (const event of contractEvents) {
    const blockNumber = parseInt(event.Block.Number);
    const timestamp = new Date(event.Block.Time).getTime() / 1000; // Convert to unix timestamp
    
    if (blockNumber > prevBlock) {
      prevBlock = blockNumber;
      promises.push(
        queue.add(() => getBlockData(chain, address, blockNumber, timestamp))
      );
    }
  }
  
  console.log(`Queuing ${promises.length} unique blocks for processing...`);
  const blockData = await Promise.all(promises);
  console.log(`All block data fetched`);
  
  // Filter successful results and calculate volume deltas
  const results = [];
  blockData.forEach(item => {
    if (item.success !== false) {
      results.push({
        liquidity: BigInt(item.liquidity),
        price: BigInt(item.price),
        volume: results.length ? BigInt(item.volume) - results[results.length - 1].volume : BigInt(item.volume),
        timestamp: item.timestamp
      });
    }
  });
  
  console.log(`Successfully processed ${results.length} out of ${blockData.length} blocks`);
  
  if (results.length === 0) {
    console.log('WARNING: No successful block data, returning empty results');
    return { priceHistory: [], volumeHistory: [], liquidityHistory: [] };
  }
  
  // Determine time step
  const steps = {
    'h1': 3600,
    'h3': 10800,
    'h12': 43200,
    'd1': 86400,
    'd7': 604800
  };
  const step = steps[granularity] || 3600;
  
  // Aggregate by time intervals
  const aggregatedData = [];
  const timeStart = Math.floor(results[0].timestamp / step) * step;
  let i = 0;
  
  while (i < results.length) {
    const timeframe = results[i];
    const currentTimestamp = aggregatedData.length ? aggregatedData[aggregatedData.length - 1].timestamp : timeStart;
    
    if (timeframe.timestamp < currentTimestamp + step) {
      // Same interval
      if (aggregatedData.length) {
        aggregatedData[aggregatedData.length - 1].liquidity = timeframe.liquidity;
        aggregatedData[aggregatedData.length - 1].volume += timeframe.volume;
        aggregatedData[aggregatedData.length - 1].price = timeframe.price;
      } else {
        aggregatedData.push({
          liquidity: timeframe.liquidity,
          price: timeframe.price,
          volume: timeframe.volume,
          timestamp: Math.floor(timeframe.timestamp / step) * step
        });
      }
      i++;
    } else if (timeframe.timestamp < currentTimestamp + step * 2) {
      // Next interval
      aggregatedData.push({
        liquidity: timeframe.liquidity,
        price: timeframe.price,
        volume: timeframe.volume,
        timestamp: Math.floor(timeframe.timestamp / step) * step
      });
      i++;
    } else {
      // Gap - fill with previous values
      aggregatedData.push({
        liquidity: aggregatedData[aggregatedData.length - 1].liquidity,
        price: aggregatedData[aggregatedData.length - 1].price,
        volume: BigInt(0),
        timestamp: currentTimestamp + step
      });
    }
  }
  
  // Format output with both raw and human-readable values
  return {
    priceHistory: aggregatedData.map(item => ({
      timestamp: item.timestamp,
      timestampISO: new Date(item.timestamp * 1000).toISOString(),
      price: (Number(item.price) / 1e18).toFixed(18).replace(/\.?0+$/, '')
    })),
    volumeHistory: aggregatedData.map(item => ({
      timestamp: item.timestamp,
      timestampISO: new Date(item.timestamp * 1000).toISOString(),
      volume: (Number(item.volume) / 1e18).toFixed(18).replace(/\.?0+$/, '')
    })),
    liquidityHistory: aggregatedData.map(item => ({
      timestamp: item.timestamp,
      timestampISO: new Date(item.timestamp * 1000).toISOString(),
      liquidity: (Number(item.liquidity) / 1e18).toFixed(18).replace(/\.?0+$/, '')
    }))
  };
}

// API Routes

// Health check
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Mobula SRG20 Historical Market Indicators API',
    endpoints: {
      health: 'GET /',
      marketIndicators: 'GET /api/srg20/:chain/:address',
      priceHistory: 'GET /api/srg20/:chain/:address/price',
      volumeHistory: 'GET /api/srg20/:chain/:address/volume',
      liquidityHistory: 'GET /api/srg20/:chain/:address/liquidity'
    }
  });
});

// Get all market indicators
app.get('/api/srg20/:chain/:address', async (req, res) => {
  try {
    const { chain, address } = req.params;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const granularity = 'h1';
    
    console.log('\n' + '='.repeat(60));
    console.log(`NEW REQUEST: GET /api/srg20/${chain}/${address}`);
    console.log(`   Page: ${page}, Limit: ${limit}`);
    console.log('='.repeat(60));
    
    // Generate cache key
    const cacheKey = `market:${chain}:${address}:${granularity}`;
    
    // Try to get from cache or database first
    let allData = await getCachedData(cacheKey);
    
    if (!allData) {
      // Check database
      const dbData = await getFromDatabase(chain, address);
      if (dbData && dbData.data) {
        allData = dbData.data;
        // Refresh cache
        await setCachedData(cacheKey, allData, CACHE_TTL);
      }
    }
    
    // If still no data, fetch from blockchain
    if (!allData) {
      allData = await parseSrgToken(chain, address, granularity);
      await setCachedData(cacheKey, allData, CACHE_TTL);
      await saveToDatabase(chain, address, allData);
    }
    
    // Apply pagination
    const totalRecords = allData.priceHistory.length;
    const totalPages = Math.ceil(totalRecords / limit);
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;
    
    console.log('\nRequest completed successfully');
    console.log(`   Total records: ${totalRecords}`);
    console.log(`   Returning: ${startIndex} to ${Math.min(endIndex, totalRecords)}`);
    console.log('='.repeat(60) + '\n');
    
    res.json({
      chain,
      address,
      pagination: {
        page,
        limit,
        total: totalRecords,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1
      },
      priceHistory: allData.priceHistory.slice(startIndex, endIndex),
      volumeHistory: allData.volumeHistory.slice(startIndex, endIndex),
      liquidityHistory: allData.liquidityHistory.slice(startIndex, endIndex)
    });
  } catch (error) {
    console.error('\nREQUEST FAILED');
    console.error('Error:', error);
    console.error('Stack:', error.stack);
    console.error('='.repeat(60) + '\n');
    res.status(500).json({
      error: error.message
    });
  }
});

// Get price history only
app.get('/api/srg20/:chain/:address/price', async (req, res) => {
  try {
    const { chain, address } = req.params;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const granularity = 'h1';
    const cacheKey = `market:${chain}:${address}:${granularity}`;
    
    // Get data from cache or database
    let allData = await getCachedData(cacheKey);
    
    if (!allData) {
      const dbData = await getFromDatabase(chain, address);
      if (dbData && dbData.data) {
        allData = dbData.data;
        await setCachedData(cacheKey, allData, CACHE_TTL);
      }
    }
    
    // If no data, fetch from blockchain
    if (!allData) {
      allData = await parseSrgToken(chain, address, granularity);
      await setCachedData(cacheKey, allData, CACHE_TTL);
      await saveToDatabase(chain, address, allData);
    }
    
    // Apply pagination
    const totalRecords = allData.priceHistory.length;
    const totalPages = Math.ceil(totalRecords / limit);
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;
    
    res.json({
      chain,
      address,
      pagination: {
        page,
        limit,
        total: totalRecords,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1
      },
      priceHistory: allData.priceHistory.slice(startIndex, endIndex)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get volume history only
app.get('/api/srg20/:chain/:address/volume', async (req, res) => {
  try {
    const { chain, address } = req.params;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const granularity = 'h1';
    const cacheKey = `market:${chain}:${address}:${granularity}`;
    
    // Get data from cache or database
    let allData = await getCachedData(cacheKey);
    
    if (!allData) {
      const dbData = await getFromDatabase(chain, address);
      if (dbData && dbData.data) {
        allData = dbData.data;
        await setCachedData(cacheKey, allData, CACHE_TTL);
      }
    }
    
    // If no data, fetch from blockchain
    if (!allData) {
      allData = await parseSrgToken(chain, address, granularity);
      await setCachedData(cacheKey, allData, CACHE_TTL);
      await saveToDatabase(chain, address, allData);
    }
    
    // Apply pagination
    const totalRecords = allData.volumeHistory.length;
    const totalPages = Math.ceil(totalRecords / limit);
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;
    
    res.json({
      chain,
      address,
      pagination: {
        page,
        limit,
        total: totalRecords,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1
      },
      volumeHistory: allData.volumeHistory.slice(startIndex, endIndex)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get liquidity history only
app.get('/api/srg20/:chain/:address/liquidity', async (req, res) => {
  try {
    const { chain, address } = req.params;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const granularity = 'h1';
    const cacheKey = `market:${chain}:${address}:${granularity}`;
    
    // Get data from cache or database
    let allData = await getCachedData(cacheKey);
    
    if (!allData) {
      const dbData = await getFromDatabase(chain, address);
      if (dbData && dbData.data) {
        allData = dbData.data;
        await setCachedData(cacheKey, allData, CACHE_TTL);
      }
    }
    
    // If no data, fetch from blockchain
    if (!allData) {
      allData = await parseSrgToken(chain, address, granularity);
      await setCachedData(cacheKey, allData, CACHE_TTL);
      await saveToDatabase(chain, address, allData);
    }
    
    // Apply pagination
    const totalRecords = allData.liquidityHistory.length;
    const totalPages = Math.ceil(totalRecords / limit);
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;
    
    res.json({
      chain,
      address,
      pagination: {
        page,
        limit,
        total: totalRecords,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1
      },
      liquidityHistory: allData.liquidityHistory.slice(startIndex, endIndex)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Database and Cache Management Endpoints

// Get all stored tokens
app.get('/api/database/tokens', async (req, res) => {
  try {
    const tokens = await getAllTokens();
    const tokenList = tokens.map(t => {
      const [chain, address] = t.split(':');
      return { chain, address };
    });
    
    res.json({
      total: tokenList.length,
      tokens: tokenList
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get data from database (no API calls, just database lookup)
app.get('/api/database/:chain/:address', async (req, res) => {
  try {
    const { chain, address } = req.params;
    const dbData = await getFromDatabase(chain, address);
    
    if (!dbData) {
      return res.status(404).json({
        error: 'Token not found in database',
        message: 'Use /api/srg20/:chain/:address to fetch and cache data first'
      });
    }
    
    res.json(dbData);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get cache statistics
app.get('/api/cache/stats', async (req, res) => {
  try {
    const stats = await getCacheStats();
    
    if (!stats) {
      return res.json({
        redis: {
          connected: false,
          message: 'Redis not connected'
        }
      });
    }
    
    res.json({
      redis: {
        connected: isRedisConnected,
        host: REDIS_HOST,
        port: REDIS_PORT,
        dbSize: stats.dbSize,
        cacheTTL: CACHE_TTL
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Clear cache for specific token
app.delete('/api/cache/:chain/:address', async (req, res) => {
  try {
    const { chain, address } = req.params;
    const cacheKey = `market:${chain}:${address}:h1`;
    
    if (!isRedisConnected) {
      return res.status(503).json({ error: 'Redis not connected' });
    }
    
    await redisClient.del(cacheKey);
    
    res.json({
      message: 'Cache cleared',
      key: cacheKey
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Health check with Redis status
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    redis: {
      connected: isRedisConnected,
      host: REDIS_HOST,
      port: REDIS_PORT
    },
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`
╔═══════════════════════════════════════════════════════════╗
║   Mobula SRG20 Historical Market Indicators API          ║
╚═══════════════════════════════════════════════════════════╝

Server running on http://localhost:${PORT}

Configuration:
   - Bitquery API: Enabled
   - Max Concurrent Requests: ${MAX_CONCURRENT_REQUESTS}
   - Max Retries: ${MAX_RETRIES}
   - Verbose Logging: Enabled

RPC Endpoints:
   - BSC: ${RPC_URLS.bsc}
   - ETH: ${RPC_URLS.eth}
   - ARB: ${RPC_URLS.arb}

API Endpoints:
  GET /api/srg20/:chain/:address
  GET /api/srg20/:chain/:address/price
  GET /api/srg20/:chain/:address/volume
  GET /api/srg20/:chain/:address/liquidity

Example:
  curl http://localhost:${PORT}/api/srg20/bsc/0x43C3EBaFdF32909aC60E80ee34aE46637E743d65
  `);
});
