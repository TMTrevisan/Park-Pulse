import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'fs/promises';
import { RESORT_PARKS } from '@/lib/parks';
import type { Ride, WaitTimeSnapshot } from '@/lib/types';

vi.mock('fs/promises', () => ({
    default: { access: vi.fn(), mkdir: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() },
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
const redisMocks = vi.hoisted(() => ({
    llen: vi.fn(), lrange: vi.fn(), rpush: vi.fn(), ltrim: vi.fn(),
    hgetall: vi.fn(), hset: vi.fn(),
}));
vi.mock('@upstash/redis', () => ({
    Redis: class {
        llen = redisMocks.llen;
        lrange = redisMocks.lrange;
        rpush = redisMocks.rpush;
        ltrim = redisMocks.ltrim;
        hgetall = redisMocks.hgetall;
        hset = redisMocks.hset;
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

    it('writes JSON aggregates and returns fresh days over stored days in date order', async () => {
        redisMocks.lrange.mockResolvedValue([{ t: '2026-06-03T16:00:00Z', w: { ride1: 10, ride2: 25 } }]);
        redisMocks.hgetall.mockResolvedValue({
            '2026-06-03': { avgWait: 30, peakAvg: 30, samples: 1 },
            '2026-06-02': { avgWait: 40, peakAvg: 50, samples: 4 },
        });
        redisMocks.hset.mockResolvedValue(0); // Redis counts new fields, including zero for an update.

        const { rollupCrowdAggregates, getCrowdCalendarDays } = await import('@/lib/data-service');
        const fresh = { avgWait: 17.5, peakAvg: 17.5, samples: 1 };
        expect(await rollupCrowdAggregates('DLR')).toEqual({ stored: 1 });
        expect(redisMocks.hset).toHaveBeenCalledWith('crowd_daily_dlr', { '2026-06-03': JSON.stringify(fresh) });

        expect(await getCrowdCalendarDays('DLR')).toEqual([
            { date: '2026-06-02', avgWait: 40, peakAvg: 50, samples: 4 },
            { date: '2026-06-03', ...fresh },
        ]);
        expect(redisMocks.hgetall).toHaveBeenCalledWith('crowd_daily_dlr');
    });
});

describe('Daily crowd aggregation', () => {
    function ride(waitTime?: number, overrides: Partial<Ride> = {}): Ride {
        return {
            id: 'ride',
            name: 'Test Ride',
            parkId: 'park',
            externalId: '',
            lastUpdated: '2026-06-01T06:00:00Z',
            entityType: 'ATTRACTION',
            status: 'OPERATING',
            queue: waitTime === undefined ? undefined : { STANDBY: { waitTime } },
            ...overrides,
        };
    }

    function snapshot(timestamp: string, ...parks: Ride[][]): WaitTimeSnapshot {
        return {
            timestamp,
            parks: parks.map((liveData, index) => ({ id: String(index), name: 'Test Park', liveData })),
        };
    }

    it('groups by resort-local day and weights each snapshot equally across parks', async () => {
        const { computeDailyCrowdAggregates } = await import('@/lib/data-service');
        const history = [
            snapshot('2026-06-02T06:30:00Z', [ride(0), ride(10)], [ride(21)]),
            snapshot('2026-06-02T06:55:00Z', [ride(30)]),
            snapshot('2026-06-02T07:05:00Z', [ride(12), ride(13), ride(13)]),
        ];

        expect(computeDailyCrowdAggregates(history, 'DLR')).toEqual({
            '2026-06-01': { avgWait: 20.2, peakAvg: 30, samples: 2 },
            '2026-06-02': { avgWait: 12.7, peakAvg: 12.7, samples: 1 },
        });
        expect(computeDailyCrowdAggregates(history, 'WDW')).toEqual({
            '2026-06-02': { avgWait: 17.7, peakAvg: 30, samples: 3 },
        });
    });

    it('skips ineligible waits and snapshots with no qualifying attractions', async () => {
        const { computeDailyCrowdAggregates } = await import('@/lib/data-service');
        const excluded = [ride(60, { status: 'CLOSED' }), ride(90, { entityType: 'SHOW' }), ride(), ride(NaN)];
        const history = [
            snapshot('2026-06-01T16:00:00Z', [ride(0), ...excluded]),
            snapshot('2026-06-01T17:00:00Z', excluded),
            snapshot('2026-06-02T16:00:00Z', []),
        ];

        expect(computeDailyCrowdAggregates(history, 'DLR')).toEqual({
            '2026-06-01': { avgWait: 0, peakAvg: 0, samples: 1 },
        });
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
