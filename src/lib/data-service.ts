import fs from "fs/promises";
import path from "path";
import { getParkLocalDayKey, PARK_NAMES, RESORT_PARKS, RIDE_METADATA_REGISTRY } from "@/lib/parks";
import type { ResortId } from "@/lib/parks";
import { WaitTimeSnapshot, ParkLiveData } from "@/lib/types";
import { Redis } from "@upstash/redis";
import { logger } from "@/lib/logger";

const DATA_FILE_PATH = (resort: ResortId) =>
    path.join(
        process.env.NODE_ENV === 'production' ? '/tmp' : process.cwd(),
        `wait_times_${resort.toLowerCase()}.json`
    );

const HISTORY_KEY = (resort: ResortId) => `wait_times_history_${resort.toLowerCase()}`;
const CROWD_DAILY_KEY = (resort: ResortId) => `crowd_daily_${resort.toLowerCase()}`;
const MAX_HISTORY_ITEMS = 10080; // 7 days of 1-minute snapshots

interface DailyCrowdAggregate {
    avgWait: number;
    peakAvg: number;
    samples: number;
}

export function computeDailyCrowdAggregates(
    history: WaitTimeSnapshot[],
    resort: ResortId,
): Record<string, DailyCrowdAggregate> {
    const days = new Map<string, { total: number; peak: number; samples: number }>();
    for (const snapshot of history) {
        let totalWait = 0;
        let rideCount = 0;
        for (const park of snapshot.parks) {
            for (const ride of park.liveData ?? []) {
                const waitTime = ride.queue?.STANDBY?.waitTime;
                if (ride.entityType === 'ATTRACTION' && ride.status === 'OPERATING'
                    && typeof waitTime === 'number' && Number.isFinite(waitTime)) {
                    totalWait += waitTime;
                    rideCount++;
                }
            }
        }
        if (rideCount === 0) continue;

        const date = getParkLocalDayKey(snapshot.timestamp, resort);
        const snapshotAvg = totalWait / rideCount;
        const day = days.get(date);
        if (day) {
            day.total += snapshotAvg;
            day.peak = Math.max(day.peak, snapshotAvg);
            day.samples++;
        } else {
            days.set(date, { total: snapshotAvg, peak: snapshotAvg, samples: 1 });
        }
    }

    return Object.fromEntries(Array.from(days, ([date, day]) => [date, {
        avgWait: Math.round(day.total / day.samples * 10) / 10,
        peakAvg: Math.round(day.peak * 10) / 10,
        samples: day.samples,
    }]));
}

interface CompactSnapshot {
    t: string;
    w: Record<string, Record<string, number>>;
}

interface LegacyCompactSnapshot {
    t: string;
    w: Record<string, number>;
}

function isWaitTimeMap(value: unknown): value is Record<string, number> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
        && Object.values(value).every(waitTime => typeof waitTime === 'number');
}

function isCompactSnapshot(item: unknown): item is CompactSnapshot | LegacyCompactSnapshot {
    if (!item || typeof item !== 'object') return false;
    const record = item as Record<string, unknown>;
    if (typeof record.t !== 'string' || !record.w || typeof record.w !== 'object' || Array.isArray(record.w)) return false;
    return isWaitTimeMap(record.w) || Object.values(record.w).every(isWaitTimeMap);
}

function compressSnapshot(snapshot: WaitTimeSnapshot): CompactSnapshot {
    const compact: CompactSnapshot = { t: snapshot.timestamp, w: {} };
    for (const park of snapshot.parks) {
        if (!park.liveData) continue;
        const waits: Record<string, number> = {};
        for (const ride of park.liveData) {
            if (typeof ride.queue?.STANDBY?.waitTime === 'number') {
                waits[ride.id] = ride.queue.STANDBY.waitTime;
            }
        }
        compact.w[park.id] = waits;
    }
    return compact;
}

function expandSnapshot(item: unknown): WaitTimeSnapshot {
    if (isCompactSnapshot(item)) {
        const legacy = isWaitTimeMap(item.w);
        const parks = isWaitTimeMap(item.w) ? { history: item.w } : item.w;
        return {
            timestamp: item.t,
            parks: Object.entries(parks).map(([parkId, waits]) => ({
                id: parkId,
                name: legacy ? "Historical Data" : PARK_NAMES[parkId] || "Unknown Park",
                liveData: Object.entries(waits).map(([id, waitTime]) => ({
                    id,
                    parkId,
                    externalId: "",
                    lastUpdated: item.t,
                    name: RIDE_METADATA_REGISTRY[id] || "Unknown Ride",
                    entityType: "ATTRACTION",
                    status: "OPERATING",
                    queue: { STANDBY: { waitTime } }
                }))
            }))
        };
    }
    return item as WaitTimeSnapshot;
}

async function ensureDirectoryExistence(filePath: string) {
    const dirname = path.dirname(filePath);
    try {
        await fs.access(dirname);
    } catch {
        await fs.mkdir(dirname, { recursive: true }).catch(() => { });
    }
}

async function fetchParkData(parkId: string): Promise<ParkLiveData> {
    const response = await fetch(
        `https://api.themeparks.wiki/v1/entity/${parkId}/live`,
        {
            next: { revalidate: 60 },
            headers: { 'User-Agent': 'DisneyRideTracker/1.0' }
        }
    );
    if (!response.ok) {
        const msg = `Failed to fetch data for park ${parkId} - ${response.status} ${response.statusText}`;
        logger.error('data-service:fetchParkData', msg);
        throw new Error(msg);
    }
    return response.json();
}

interface FailedPark {
    parkId: string;
    error: string;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function fetchResortParks(resort: ResortId) {
    const parkIds = RESORT_PARKS[resort];
    const outcomes = await Promise.allSettled(parkIds.map(fetchParkData));
    const parks: ParkLiveData[] = [];
    const failedParks: FailedPark[] = [];

    outcomes.forEach((outcome, index) => {
        if (outcome.status === 'fulfilled') {
            parks.push(outcome.value);
        } else {
            failedParks.push({ parkId: parkIds[index], error: errorMessage(outcome.reason) });
        }
    });

    return { parks, failedParks };
}

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

const redis = (url && token)
    ? new Redis({ url, token })
    : null;

export async function getHistory(resort: ResortId = 'DLR'): Promise<WaitTimeSnapshot[]> {
    if (redis) {
        try {
            // Upstash REST API has a 10MB response limit. 7 days of 1-minute data is ~15MB.
            // We must fetch in chunks to avoid ERR max request size exceeded.
            const totalItems = await redis.llen(HISTORY_KEY(resort));
            let rawResult: unknown[] = [];
            
            const chunkSize = 2000;
            for (let i = 0; i < totalItems; i += chunkSize) {
                const chunk = await redis.lrange(HISTORY_KEY(resort), i, i + chunkSize - 1);
                rawResult = rawResult.concat(chunk);
            }

            // Downsample to reduce payload size to the client (Vercel 4.5MB limit)
            const now = Date.now();
            const ONE_DAY = 24 * 60 * 60 * 1000;
            
            const downsampled: unknown[] = [];
            let lastTime = 0;
            
            for (const item of rawResult) {
                if (isCompactSnapshot(item)) {
                    const time = new Date(item.t).getTime();
                    const age = now - time;
                    
                    // 15 min resolution for the last 24 hours
                    // 60 min resolution for data older than 24 hours
                    const requiredGap = age < ONE_DAY ? 15 * 60 * 1000 : 60 * 60 * 1000;
                    
                    if (time - lastTime >= requiredGap) {
                        downsampled.push(item);
                        lastTime = time;
                    }
                }
            }

            return downsampled.map(expandSnapshot) || [];
        } catch (error) {
            logger.error("data-service:getHistory", "KV Read Error", error);
            // Fallback to local files in dev
            if (process.env.NODE_ENV === 'development') {
                try {
                    const filePath = DATA_FILE_PATH(resort);
                    await ensureDirectoryExistence(filePath);
                    const fileContent = await fs.readFile(filePath, "utf-8");
                    const parsed = JSON.parse(fileContent);
                    return parsed.map(expandSnapshot);
                } catch { }
            }
            return [];
        }
    } else {
        try {
            const filePath = DATA_FILE_PATH(resort);
            await ensureDirectoryExistence(filePath);
            const fileContent = await fs.readFile(filePath, "utf-8");
            const parsed = JSON.parse(fileContent);
            return parsed.map(expandSnapshot);
        } catch {
            return [];
        }
    }
}

export async function rollupCrowdAggregates(resort: ResortId) {
    if (!redis) return { stored: 0 };

    const days = Object.entries(computeDailyCrowdAggregates(await getHistory(resort), resort));
    if (days.length > 0) {
        await redis.hset(CROWD_DAILY_KEY(resort), Object.fromEntries(
            days.map(([date, aggregate]) => [date, JSON.stringify(aggregate)]),
        ));
    }
    return { stored: days.length };
}

export async function getCrowdCalendarDays(resort: ResortId) {
    const [persisted, history] = await Promise.all([
        redis?.hgetall<Record<string, DailyCrowdAggregate>>(CROWD_DAILY_KEY(resort)),
        getHistory(resort),
    ]);
    const days = { ...persisted, ...computeDailyCrowdAggregates(history, resort) };
    return Object.keys(days).sort().map(date => ({ date, ...days[date] }));
}

async function saveSnapshot(snapshot: WaitTimeSnapshot, currentHistory: WaitTimeSnapshot[], resort: ResortId): Promise<'saved' | 'skipped'> {
    const lastSnapshot = currentHistory[currentHistory.length - 1];
    const lastTime = lastSnapshot ? new Date(lastSnapshot.timestamp).getTime() : 0;
    const currentTime = new Date(snapshot.timestamp).getTime();

    if (currentTime - lastTime < 60 * 1000) return 'skipped';

    const leanSnapshot: WaitTimeSnapshot = {
        ...snapshot,
        parks: snapshot.parks.map(park => ({
            ...park,
            liveData: park.liveData.map(ride => {
                const { forecast, ...rest } = ride;
                return rest;
            })
        }))
    };

    if (redis) {
        try {
            const compact = compressSnapshot(snapshot);
            await redis.rpush(HISTORY_KEY(resort), compact);
            await redis.ltrim(HISTORY_KEY(resort), -MAX_HISTORY_ITEMS, -1);
        } catch (error) {
            logger.error("data-service:saveSnapshot", "KV Write Error", error);
            throw error;
        }
    } else {
        try {
            const filePath = DATA_FILE_PATH(resort);
            const newHistory = [...currentHistory, leanSnapshot];
            if (newHistory.length > MAX_HISTORY_ITEMS) newHistory.shift();
            await fs.writeFile(filePath, JSON.stringify(newHistory, null, 2));
        } catch (error) {
            logger.warn("data-service:saveSnapshot", "FS Write Error", error);
            throw error;
        }
    }
    return 'saved';
}

export async function getWaitTimes(includeHistory: boolean = false, resort: ResortId = 'DLR') {
    const timestamp = new Date().toISOString();
    const { parks, failedParks } = await fetchResortParks(resort);
    const currentSnapshot: WaitTimeSnapshot = { timestamp, parks };

    if (includeHistory) {
        const history = await getHistory(resort);
        return {
            current: currentSnapshot,
            history: [...history, currentSnapshot],
            failedParks,
        };
    }

    return {
        current: currentSnapshot,
        history: [],
        failedParks,
    };
}

export async function fetchAndSaveSnapshot(resort: ResortId = 'DLR') {
    const timestamp = new Date().toISOString();
    const { parks, failedParks } = await fetchResortParks(resort);

    if (parks.length === 0) {
        return {
            success: false,
            timestamp,
            saved: false,
            failedParks,
            error: `Failed to fetch all parks for ${resort} (${failedParks.length} failed)`,
        };
    }

    try {
        const history = await getHistory(resort);
        const outcome = await saveSnapshot({ timestamp, parks }, history, resort);
        return { success: true, timestamp, saved: outcome === 'saved', failedParks };
    } catch (error: unknown) {
        return { success: false, timestamp, saved: false, failedParks, error: errorMessage(error) };
    }
}

export async function trimHistory(resort: ResortId = 'DLR') {
    if (redis) {
        try {
            const key = HISTORY_KEY(resort);
            const len = await redis.llen(key);
            if (len > MAX_HISTORY_ITEMS) {
                await redis.ltrim(key, -MAX_HISTORY_ITEMS, -1);
                return { trimmed: true, original: len, final: MAX_HISTORY_ITEMS };
            }
            return { trimmed: false, length: len };
        } catch (error) {
            logger.error("data-service:trimHistory", "Cron Trim Error", error);
            throw error;
        }
    }
    return { error: "Redis not configured" };
}

export async function getRideHistory(rideId: string, resort: ResortId = 'DLR') {
    const history = await getHistory(resort);
    return history.map(snapshot => {
        let waitTime = null;
        for (const park of snapshot.parks) {
            if (!park.liveData) continue;
            const ride = park.liveData.find((r) => r.id === rideId);
            if (ride?.queue?.STANDBY && typeof ride.queue.STANDBY.waitTime === 'number') {
                waitTime = ride.queue.STANDBY.waitTime;
                break;
            }
        }
        return { timestamp: snapshot.timestamp, waitTime };
    }).filter((point): point is { timestamp: string, waitTime: number } => point.waitTime !== null);
}

export async function getRideDetails(rideId: string, resort: ResortId = 'DLR') {
    const parkIds = RESORT_PARKS[resort];
    const results = await Promise.all(
        parkIds.map(id => fetchParkData(id).catch(() => ({ liveData: [] })))
    );
    for (const data of results) {
        const ride = (data.liveData || []).find((r) => r.id === rideId);
        if (ride) return ride;
    }
    return null;
}
