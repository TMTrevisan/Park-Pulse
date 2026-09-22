import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'fs/promises';
import { RESORT_PARKS } from '@/lib/parks';

vi.mock('fs/promises', () => ({
    default: { access: vi.fn(), mkdir: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() },
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
const redisMocks = vi.hoisted(() => ({
    llen: vi.fn(), lrange: vi.fn(), rpush: vi.fn(), ltrim: vi.fn(),
}));
vi.mock('@upstash/redis', () => ({
    Redis: class {
        llen = redisMocks.llen;
        lrange = redisMocks.lrange;
        rpush = redisMocks.rpush;
        ltrim = redisMocks.ltrim;
    },
}));

describe('Compact history', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.resetAllMocks();
        vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example.com');
        vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'test');
        redisMocks.llen.mockResolvedValue(1);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it('expands real park IDs and names, including unknown parks and zero waits', async () => {
        const parkId = RESORT_PARKS.WDW[0];
        redisMocks.lrange.mockResolvedValue([{
            t: new Date().toISOString(),
            w: { [parkId]: { ride1: 0 }, unknown: { ride2: 45 } },
        }]);
        const { getHistory } = await import('@/lib/data-service');
        const history = await getHistory('WDW');
        expect(redisMocks.lrange).toHaveBeenCalledWith('wait_times_history_wdw', 0, 1999);
        expect(history[0].parks).toMatchObject([
            { id: parkId, name: 'Magic Kingdom', liveData: [{ id: 'ride1', parkId, queue: { STANDBY: { waitTime: 0 } } }] },
            { id: 'unknown', name: 'Unknown Park', liveData: [{ id: 'ride2', name: 'Unknown Ride', queue: { STANDBY: { waitTime: 45 } } }] },
        ]);
    });

    it('preserves legacy synthetic history parks', async () => {
        redisMocks.lrange.mockResolvedValue([{ t: new Date().toISOString(), w: { ride1: 15 } }]);
        const { getHistory } = await import('@/lib/data-service');
        expect((await getHistory())[0].parks).toMatchObject([
            { id: 'history', name: 'Historical Data', liveData: [{ id: 'ride1', queue: { STANDBY: { waitTime: 15 } } }] },
        ]);
    });

    it('downsamples history through the production reader', async () => {
        const now = Date.now();
        const snapshots = Array.from({ length: 2881 }, (_, i) => ({
            t: new Date(now - (2880 - i) * 60000).toISOString(),
            w: { ride1: 10 },
        }));
        redisMocks.llen.mockResolvedValue(snapshots.length);
        redisMocks.lrange.mockImplementation(async (_key: string, start: number, end: number) => snapshots.slice(start, end + 1));
        const { getHistory } = await import('@/lib/data-service');
        const history = await getHistory();
        expect(history.length).toBeGreaterThan(110);
        expect(history.length).toBeLessThan(130);
    });

    it('stores waits grouped by park and reads them back with their identities', async () => {
        redisMocks.llen.mockResolvedValue(0);
        vi.stubGlobal('fetch', vi.fn(async (input: string) => {
            const id = input.split('/').at(-2);
            return new Response(JSON.stringify({
                id, name: 'Park', liveData: [
                    { id: 'ride1', queue: { STANDBY: { waitTime: 0 } } },
                    { id: 'closed-ride' },
                ],
            }));
        }));
        const { fetchAndSaveSnapshot, getHistory } = await import('@/lib/data-service');
        expect(await fetchAndSaveSnapshot('WDW')).toMatchObject({ success: true, saved: true });
        const compact = redisMocks.rpush.mock.calls[0][1];
        expect(compact.w).toEqual(Object.fromEntries(RESORT_PARKS.WDW.map(id => [id, { ride1: 0 }])));
        redisMocks.llen.mockResolvedValue(1);
        redisMocks.lrange.mockResolvedValue([compact]);
        expect((await getHistory('WDW'))[0].parks.map(park => park.id)).toEqual(RESORT_PARKS.WDW);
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
