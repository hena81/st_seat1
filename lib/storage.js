const fs = require('fs');
const path = require('path');
const { Redis } = require('@upstash/redis');

const dataDir = path.join(__dirname, '..', 'data');

const redisUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const hasRedis = Boolean(redisUrl && redisToken);

const redis = hasRedis ? new Redis({ url: redisUrl, token: redisToken }) : null;

function readLocalJSON(filename) {
    const filePath = path.join(dataDir, filename);
    if (!fs.existsSync(filePath)) {
        return filename === 'students.json' || filename === 'users.json' ? [] : {};
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeLocalJSON(filename, data) {
    if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
    }
    const filePath = path.join(dataDir, filename);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

async function readJSON(filename) {
    if (!redis) {
        return readLocalJSON(filename);
    }

    const key = `st_seat:${filename}`;
    const value = await redis.get(key);
    if (value !== null && value !== undefined) {
        return value;
    }

    // Seed Redis from bundled data/* on first access
    const seed = readLocalJSON(filename);
    await redis.set(key, seed);
    return seed;
}

async function writeJSON(filename, data) {
    if (!redis) {
        writeLocalJSON(filename, data);
        return;
    }

    const key = `st_seat:${filename}`;
    await redis.set(key, data);
}

async function saveLogo(buffer, contentType) {
    const payload = {
        data: buffer.toString('base64'),
        contentType: contentType || 'image/jpeg'
    };

    if (!redis) {
        writeLocalJSON('logo.json', payload);
        return;
    }

    await redis.set('st_seat:logo', payload);
}

async function getLogo() {
    if (!redis) {
        const filePath = path.join(dataDir, 'logo.json');
        if (!fs.existsSync(filePath)) return null;
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }

    return await redis.get('st_seat:logo');
}

module.exports = {
    hasRedis,
    readJSON,
    writeJSON,
    saveLogo,
    getLogo
};
