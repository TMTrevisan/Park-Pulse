import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'fs/promises';
import { RESORT_PARKS } from '@/lib/parks';

vi.mock('fs/promises', () => ({
    default: { access: vi.fn(), mkdir: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() },
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
import type { Ride } from '@/lib/types';
import { RIDE_METADATA_REGISTRY } from '@/lib/parks';

// A mock of the functions we need to test
interface CompactSnapshot {
    t: string;
    w: Record<string, number>;
}

interface HistoricalSnapshot {
    timestamp: string;
    parks: {
        id: string;
        name: string;
        liveData: (Pick<Ride, 'id' | 'name' | 'entityType' | 'status'> & {
            queue: { STANDBY: { waitTime: number } };
        })[];
    }[];
}

function isCompactSnapshot(item: CompactSnapshot | HistoricalSnapshot): item is CompactSnapshot {
    const candidate = item as Partial<CompactSnapshot>;
    return typeof candidate?.t === 'string' && typeof candidate?.w === 'object';
}

function expandSnapshot(item: CompactSnapshot | HistoricalSnapshot): HistoricalSnapshot {
    if (!item) return item;
    if (isCompactSnapshot(item)) {
        return {
            timestamp: item.t,
            parks: [{
                id: "history",
                name: "Historical Data",
                liveData: Object.entries(item.w).map(([id, waitTime]) => ({
                    id,
                    name: RIDE_METADATA_REGISTRY[id] || "Unknown Ride",
                    entityType: "ATTRACTION",
                    status: "OPERATING",
                    queue: { STANDBY: { waitTime } }
                }))
            }]
        };
    }
    return item;
}

function simulateDownsampling(rawResult: CompactSnapshot[], now: number) {
    const ONE_DAY = 24 * 60 * 60 * 1000;
    const downsampled: CompactSnapshot[] = [];
    let lastTime = 0;
    
    for (const item of rawResult) {
        if (isCompactSnapshot(item)) {
            const time = new Date(item.t).getTime();
            const age = now - time;
            const requiredGap = age < ONE_DAY ? 15 * 60 * 1000 : 60 * 60 * 1000;
            
            if (time - lastTime >= requiredGap) {
                downsampled.push(item);
                lastTime = time;
            }
        }
    }
    return downsampled.map(expandSnapshot);
}

describe('Data Pipeline Integrity & Regressions', () => {
    
    it('should correctly expand a compact snapshot into a full WaitTimeSnapshot', () => {
        const compact = {
            t: "2026-05-15T12:00:00Z",
            w: {
                "ride-space-mountain": 45,
                "ride-pirates": 15
            }
        };

        const expanded = expandSnapshot(compact);
        
        expect(expanded.timestamp).toBe("2026-05-15T12:00:00Z");
        expect(expanded.parks[0].liveData.length).toBe(2);
        
        const spaceMountain = expanded.parks[0].liveData.find((r) => r.id === "ride-space-mountain");
        expect(spaceMountain!.queue.STANDBY.waitTime).toBe(45);
    });

    it('should safely downsample history payloads to prevent memory limits', () => {
        const now = new Date("2026-05-15T12:00:00Z").getTime();
        const rawResult = [];
        
        // Generate 1 data point per minute for the last 48 hours (2880 points)
        for (let i = 2880; i >= 0; i--) {
            const time = new Date(now - i * 60 * 1000).toISOString();
            rawResult.push({ t: time, w: { "test-ride": 10 } });
        }

        const downsampled = simulateDownsampling(rawResult, now);

        // Within 24 hours: 15-min intervals (24 * 60 / 15 = 96 points)
        // Older than 24 hours: 60-min intervals (24 * 60 / 60 = 24 points)
        // Total should be roughly 120 points, far less than 2880.
        expect(downsampled.length).toBeLessThan(130);
        expect(downsampled.length).toBeGreaterThan(110);
        
        // Verify format
        expect(downsampled[0].parks[0].liveData[0].queue.STANDBY.waitTime).toBe(10);
    });

    it('should fall back to Unknown Ride for unregistered ride IDs safely', () => {
        const compact = {
            t: "2026-05-15T12:00:00Z",
            w: { "ride-does-not-exist-99": 100 }
        };
        const expanded = expandSnapshot(compact);
        expect(expanded.parks[0].liveData[0].name).toBe("Unknown Ride");
    });
});


describe('Snapshot ingestion outcomes', () => {
    const fetchMock = vi.fn<typeof fetch>();

    beforeEach(() => {
        vi.resetModules();
        vi.resetAllMocks();
        for (const key of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']) {
            vi.stubEnv(key, '');
        }
        vi.stubGlobal('fetch', fetchMock);
        vi.mocked(fs.readFile).mockResolvedValue('[]');
        vi.mocked(fs.writeFile).mockResolvedValue();
        fetchMock.mockImplementation(async (input) => {
            const parkId = String(input).split('/').at(-2);
            return new Response(JSON.stringify({ id: parkId, name: 'Test Park', liveData: [] }));
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    it('reports total upstream failure without saving or reading history', async () => {
        fetchMock.mockRejectedValue(new Error('Upstream offline'));
        const { fetchAndSaveSnapshot } = await import('@/lib/data-service');
        const result = await fetchAndSaveSnapshot('DLR');
        expect(result).toMatchObject({ success: false, saved: false, error: expect.any(String) });
        expect(result.failedParks).toEqual(RESORT_PARKS.DLR.map(parkId => ({ parkId, error: 'Upstream offline' })));
        expect(fs.writeFile).not.toHaveBeenCalled();
        expect(fs.readFile).not.toHaveBeenCalled();
    });

    it('saves only successful parks when an upstream HTTP request fails', async () => {
        fetchMock.mockResolvedValueOnce(new Response('', { status: 503, statusText: 'Unavailable' }));
        const { fetchAndSaveSnapshot } = await import('@/lib/data-service');
        const result = await fetchAndSaveSnapshot('DLR');
        expect(result).toMatchObject({ success: true, saved: true });
        expect(result.failedParks).toEqual([{ parkId: RESORT_PARKS.DLR[0], error: expect.stringContaining('503') }]);
        const written = JSON.parse(String(vi.mocked(fs.writeFile).mock.calls[0][1]));
        expect(written[0].parks.map((park: { id: string }) => park.id)).toEqual(RESORT_PARKS.DLR.slice(1));
    });

    it('reports filesystem write failures', async () => {
        vi.mocked(fs.writeFile).mockRejectedValue(new Error('Disk full'));
        const { fetchAndSaveSnapshot } = await import('@/lib/data-service');
        expect(await fetchAndSaveSnapshot()).toMatchObject({ success: false, saved: false, failedParks: [], error: 'Disk full' });
    });

    it('reports a deduplicated snapshot as skipped', async () => {
        vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify([{ timestamp: new Date().toISOString(), parks: [] }]));
        const { fetchAndSaveSnapshot } = await import('@/lib/data-service');
        expect(await fetchAndSaveSnapshot()).toMatchObject({ success: true, saved: false, failedParks: [] });
        expect(fs.writeFile).not.toHaveBeenCalled();
    });

    it.each([false, true])('includes failed parks in wait times (history: %s)', async (includeHistory) => {
        fetchMock.mockRejectedValueOnce('Network unavailable');
        const { getWaitTimes } = await import('@/lib/data-service');
        const result = await getWaitTimes(includeHistory);
        expect(result.failedParks).toEqual([{ parkId: RESORT_PARKS.DLR[0], error: 'Network unavailable' }]);
        expect(result.current.parks.map(park => park.id)).toEqual(RESORT_PARKS.DLR.slice(1));
        expect(result.history).toEqual(includeHistory ? [result.current] : []);
    });
});
