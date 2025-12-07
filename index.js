const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const app = express();

app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Headers", "*");
    res.header("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.header("Access-Control-Max-Age", "86400");
    next();
});

// Configuración
const config = {
    port: 11471,
    host: '0.0.0.0',
    m3uUrl: "https://iptv-org.github.io/iptv/index.m3u", // Tu lista pública
    cacheFile: path.join(__dirname, 'channels_cache.json'),
    cacheDuration: 30 * 60 * 1000 // 30 minutos
};

// Manifest
const manifest = {
    "id": "com.iptv.full",
    "version": "4.0.0",
    "name": "📺 IPTV Full (All Channels)",
    "description": "All IPTV channels from public list",
    "resources": ["catalog", "stream"],
    "types": ["channel", "tv"],
    "idPrefixes": ["iptv_"],
    "catalogs": [
        {
            "type": "channel",
            "id": "all_channels",
            "name": "All IPTV Channels",
            "extra": [
                {
                    "name": "search",
                    "isRequired": false
                },
                {
                    "name": "genre",
                    "isRequired": false,
                    "options": [
                        "General", "News", "Sports", "Entertainment", 
                        "Movies", "Music", "Kids", "Documentary", 
                        "Educational", "Religious", "Regional"
                    ]
                }
            ]
        }
    ],
    "background": "https://images.unsplash.com/photo-1593359677879-a4bb92f829d1",
    "logo": "https://cdn-icons-png.flaticon.com/512/2976/2976215.png"
};

// Variables globales
let allChannels = [];
let lastCacheUpdate = 0;
let channelStats = {
    total: 0,
    byCountry: {},
    byCategory: {}
};

// Función para parsear M3U
async function parseM3U(content) {
    const channels = [];
    const lines = content.split('\n');
    
    let currentChannel = null;
    let channelIndex = 0;
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        
        if (line.startsWith('#EXTINF:')) {
            currentChannel = {
                rawLine: line,
                name: '',
                tvgId: '',
                tvgName: '',
                tvgLogo: '',
                groupTitle: '',
                url: ''
            };
            
            // Extraer metadatos
            const metadata = line.substring(8);
            const commaIndex = metadata.lastIndexOf(',');
            const attributes = metadata.substring(0, commaIndex);
            currentChannel.name = metadata.substring(commaIndex + 1).trim();
            
            // Parsear atributos
            const attrRegex = /([a-zA-Z-]+)="([^"]*)"/g;
            let match;
            while ((match = attrRegex.exec(attributes)) !== null) {
                const [_, key, value] = match;
                switch(key.toLowerCase()) {
                    case 'tvg-id':
                        currentChannel.tvgId = value;
                        break;
                    case 'tvg-name':
                        currentChannel.tvgName = value;
                        break;
                    case 'tvg-logo':
                        currentChannel.tvgLogo = value;
                        break;
                    case 'group-title':
                        currentChannel.groupTitle = value;
                        break;
                }
            }
            
            // Buscar URL en las siguientes líneas
            for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
                const nextLine = lines[j].trim();
                if (nextLine && !nextLine.startsWith('#')) {
                    currentChannel.url = nextLine;
                    break;
                }
            }
            
            // Solo agregar si tiene URL válida
            if (currentChannel.url && currentChannel.url.startsWith('http')) {
                channelIndex++;
                const channelId = `iptv_${channelIndex}`;
                
                // Determinar categoría basada en groupTitle
                let category = "General";
                if (currentChannel.groupTitle) {
                    const groupLower = currentChannel.groupTitle.toLowerCase();
                    if (groupLower.includes('news')) category = "News";
                    else if (groupLower.includes('sport')) category = "Sports";
                    else if (groupLower.includes('movie') || groupLower.includes('cine')) category = "Movies";
                    else if (groupLower.includes('music')) category = "Music";
                    else if (groupLower.includes('kid') || groupLower.includes('children')) category = "Kids";
                    else if (groupLower.includes('docu')) category = "Documentary";
                    else if (groupLower.includes('educ')) category = "Educational";
                    else if (groupLower.includes('relig')) category = "Religious";
                    else if (groupLower.includes('entertain')) category = "Entertainment";
                    else category = currentChannel.groupTitle.split(';')[0] || "General";
                }
                
                // Determinar país basado en nombre o grupo
                let country = "International";
                const countryPatterns = {
                    'USA': ['usa', 'united states', 'american'],
                    'UK': ['uk', 'united kingdom', 'british'],
                    'ES': ['españ', 'spanish', 'spain'],
                    'FR': ['french', 'france'],
                    'DE': ['german', 'deutsch', 'germany'],
                    'IT': ['italian', 'italy'],
                    'AR': ['argentina', 'argentinian'],
                    'MX': ['mexic', 'mexican'],
                    'BR': ['brazil', 'brasil', 'brazilian']
                };
                
                const searchString = (currentChannel.name + ' ' + currentChannel.groupTitle).toLowerCase();
                for (const [countryCode, patterns] of Object.entries(countryPatterns)) {
                    if (patterns.some(pattern => searchString.includes(pattern))) {
                        country = countryCode;
                        break;
                    }
                }
                
                channels.push({
                    id: channelId,
                    name: currentChannel.name,
                    tvgId: currentChannel.tvgId,
                    tvgName: currentChannel.tvgName,
                    logo: currentChannel.tvgLogo || `https://ui-avatars.com/api/?name=${encodeURIComponent(currentChannel.name)}&background=random`,
                    url: currentChannel.url,
                    groupTitle: currentChannel.groupTitle,
                    category: category,
                    country: country,
                    description: `${currentChannel.name}${currentChannel.groupTitle ? ` | ${currentChannel.groupTitle}` : ''}`,
                    type: "channel"
                });
            }
            
            currentChannel = null;
        }
    }
    
    return channels;
}

// Cargar o actualizar cache
async function loadChannels() {
    try {
        const now = Date.now();
        
        // Intentar cargar de cache primero
        if (fs.existsSync(config.cacheFile) && (now - lastCacheUpdate) < config.cacheDuration) {
            const cacheData = JSON.parse(fs.readFileSync(config.cacheFile, 'utf8'));
            allChannels = cacheData.channels;
            channelStats = cacheData.stats;
            console.log(`[CACHE] Cargados ${allChannels.length} canales desde cache`);
            return;
        }
        
        console.log(`[DOWNLOAD] Descargando lista M3U desde: ${config.m3uUrl}`);
        const response = await axios.get(config.m3uUrl, {
            timeout: 30000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
        });
        
        console.log(`[PARSE] Parseando lista M3U...`);
        allChannels = await parseM3U(response.data);
        
        // Calcular estadísticas
        channelStats.total = allChannels.length;
        channelStats.byCountry = {};
        channelStats.byCategory = {};
        
        allChannels.forEach(channel => {
            channelStats.byCountry[channel.country] = (channelStats.byCountry[channel.country] || 0) + 1;
            channelStats.byCategory[channel.category] = (channelStats.byCategory[channel.category] || 0) + 1;
        });
        
        // Guardar en cache
        const cacheData = {
            channels: allChannels,
            stats: channelStats,
            lastUpdated: now
        };
        
        fs.writeFileSync(config.cacheFile, JSON.stringify(cacheData, null, 2));
        lastCacheUpdate = now;
        
        console.log(`[SUCCESS] ${allChannels.length} canales cargados exitosamente`);
        console.log(`[STATS] Países: ${Object.keys(channelStats.byCountry).length}`);
        console.log(`[STATS] Categorías: ${Object.keys(channelStats.byCategory).length}`);
        
    } catch (error) {
        console.error(`[ERROR] Error al cargar canales:`, error.message);
        
        // Intentar cargar cache como respaldo
        if (fs.existsSync(config.cacheFile)) {
            const cacheData = JSON.parse(fs.readFileSync(config.cacheFile, 'utf8'));
            allChannels = cacheData.channels;
            channelStats = cacheData.stats;
            console.log(`[FALLBACK] Usando cache con ${allChannels.length} canales`);
        }
    }
}

// ROUTES

// Manifest
app.get("/manifest.json", (req, res) => {
    res.json(manifest);
});

// Catálogo completo con paginación
app.get("/catalog/channel/all_channels.json", (req, res) => {
    const { search, genre, skip = 0 } = req.query;
    const skipNum = parseInt(skip) || 0;
    const limit = 100; // Máximo por página
    
    let filteredChannels = [...allChannels];
    
    // Aplicar filtros
    if (search) {
        const searchLower = search.toLowerCase();
        filteredChannels = filteredChannels.filter(ch => 
            ch.name.toLowerCase().includes(searchLower) ||
            (ch.groupTitle && ch.groupTitle.toLowerCase().includes(searchLower))
        );
    }
    
    if (genre && genre !== 'General') {
        filteredChannels = filteredChannels.filter(ch => 
            ch.category.toLowerCase().includes(genre.toLowerCase())
        );
    }
    
    // Paginación
    const paginated = filteredChannels.slice(skipNum, skipNum + limit);
    
    const metas = paginated.map(channel => ({
        id: channel.id,
        type: "channel",
        name: channel.name,
        poster: channel.logo,
        posterShape: "square",
        background: channel.logo,
        logo: channel.logo,
        description: channel.description,
        genres: [channel.category],
        releaseInfo: channel.country,
        country: channel.country,
        imdbRating: "TV-G",
        runtime: "24h"
    }));
    
    res.json({
        metas,
        hasMore: (skipNum + limit) < filteredChannels.length,
        cacheMaxAge: 3600
    });
});

// Stream
app.get("/stream/channel/:id.json", (req, res) => {
    const channelId = req.params.id;
    const channel = allChannels.find(c => c.id === channelId);
    
    if (!channel) {
        return res.json({ streams: [] });
    }
    
    console.log(`[STREAM] ${channel.name} -> ${channel.url.substring(0, 100)}...`);
    
    res.json({
        streams: [
            {
                title: `${channel.name} - Live`,
                url: channel.url,
                name: "Direct Stream",
                behaviorHints: {
                    notWebReady: false,
                    headers: {
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                        "Referer": "https://player.strem.io/"
                    },
                    // Añadir proxy si es necesario
                    proxy: {
                        redirects: 3,
                        timeout: 30000
                    }
                }
            }
        ]
    });
});

// Endpoints adicionales

// Estadísticas
app.get("/stats", (req, res) => {
    res.json({
        totalChannels: channelStats.total,
        lastUpdate: new Date(lastCacheUpdate).toISOString(),
        countries: Object.keys(channelStats.byCountry).length,
        categories: Object.keys(channelStats.byCategory),
        byCountry: channelStats.byCountry,
        byCategory: channelStats.byCategory
    });
});

// Buscar canales
app.get("/search", (req, res) => {
    const { q, limit = 20 } = req.query;
    
    if (!q) {
        return res.json({ results: [] });
    }
    
    const searchLower = q.toLowerCase();
    const results = allChannels
        .filter(ch => 
            ch.name.toLowerCase().includes(searchLower) ||
            (ch.groupTitle && ch.groupTitle.toLowerCase().includes(searchLower))
        )
        .slice(0, parseInt(limit))
        .map(ch => ({
            id: ch.id,
            name: ch.name,
            category: ch.category,
            country: ch.country,
            logo: ch.logo,
            streamUrl: `/stream/channel/${ch.id}.json`
        }));
    
    res.json({ query: q, count: results.length, results });
});

// Listar canales por categoría
app.get("/category/:category", (req, res) => {
    const { category } = req.params;
    const channels = allChannels.filter(ch => 
        ch.category.toLowerCase() === category.toLowerCase()
    );
    
    res.json({
        category,
        count: channels.length,
        channels: channels.map(ch => ({
            id: ch.id,
            name: ch.name,
            country: ch.country,
            logo: ch.logo
        }))
    });
});

// Forzar actualización
app.get("/refresh", async (req, res) => {
    await loadChannels();
    res.json({ 
        success: true, 
        message: `Canales actualizados: ${allChannels.length}` 
    });
});

// Health check
app.get("/health", (req, res) => {
    res.json({
        status: "OK",
        version: manifest.version,
        channels: allChannels.length,
        cacheAge: lastCacheUpdate ? Date.now() - lastCacheUpdate : 0,
        memory: process.memoryUsage()
    });
});

// Inicializar y arrancar servidor
async function startServer() {
    console.log(`\n╔══════════════════════════════════════════════════╗`);
    console.log(`║       STREMIO IPTV - TODOS LOS CANALES          ║`);
    console.log(`╚══════════════════════════════════════════════════╝\n`);
    
    // Cargar canales al inicio
    await loadChannels();
    
    // Actualizar cada 30 minutos
    setInterval(loadChannels, config.cacheDuration);
    
    // Iniciar servidor
    app.listen(config.port, config.host, () => {
        console.log(`✅ Servidor iniciado en puerto: ${config.port}`);
        console.log(`📡 URL del addon: http://localhost:${config.port}/manifest.json`);
        console.log(`🌐 URL en red local: http://192.168.0.18:${config.port}/manifest.json\n`);
        
        console.log(`📊 ESTADÍSTICAS:`);
        console.log(`   • Total canales: ${channelStats.total}`);
        console.log(`   • Países: ${Object.keys(channelStats.byCountry).length}`);
        console.log(`   • Categorías: ${Object.keys(channelStats.byCategory).length}\n`);
        
        console.log(`🔧 ENDPOINTS:`);
        console.log(`   • Health: http://localhost:${config.port}/health`);
        console.log(`   • Stats: http://localhost:${config.port}/stats`);
        console.log(`   • Search: http://localhost:${config.port}/search?q=news`);
        console.log(`   • Refresh: http://localhost:${config.port}/refresh\n`);
        
        console.log(`📺 EJEMPLOS DE CANALES (primeros 5):`);
        allChannels.slice(0, 5).forEach((ch, i) => {
            console.log(`   ${i+1}. ${ch.name} [${ch.country}] - ${ch.category}`);
        });
        
        console.log(`\n💡 Para instalar en Stremio:`);
        console.log(`   1. Abre Stremio Desktop`);
        console.log(`   2. Ve a Ajustes > Servidor`);
        console.log(`   3. DESACTIVA "HTTPS para addons locales"`);
        console.log(`   4. Addons > Enter URL > http://192.168.0.18:${config.port}/manifest.json`);
        
        console.log(`\n⚠️  Nota: Algunos streams pueden requerir VPN o no estar disponibles`);
    });
}

// Manejar errores no capturados
process.on('unhandledRejection', (error) => {
    console.error('[ERROR] Unhandled rejection:', error);
});

// Iniciar
startServer().catch(console.error);