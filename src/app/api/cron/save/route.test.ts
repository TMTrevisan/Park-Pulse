// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAndSaveSnapshot } from '@/lib/data-service';
import { GET } from './route';

vi.mock('@/lib/data-service', () => ({ fetchAndSaveSnapshot: vi.fn() }));
vi.mock('@/lib/cron-auth', () => ({ isCronAuthorized: () => true }));

const saved = { success: true, saved: true, timestamp: '2026-09-22T12:00:00Z', failedParks: [] };
const failed = { ...saved, success: false, saved: false, error: 'Upstream offline' };
const skipped = { ...saved, saved: false };

describe('Save cron outcomes', () => {
    beforeEach(() => vi.resetAllMocks());

    it.each([
        { dlr: failed, wdw: failed, status: 500, success: false },
        { dlr: failed, wdw: saved, status: 200, success: true },
        { dlr: saved, wdw: failed, status: 200, success: true },
        { dlr: saved, wdw: saved, status: 200, success: true },
        { dlr: skipped, wdw: skipped, status: 200, success: false },
        { dlr: failed, wdw: skipped, status: 200, success: false },
    ])('returns $status and success=$success for DLR=$dlr.saved WDW=$wdw.saved', async ({ dlr, wdw, status, success }) => {
        vi.mocked(fetchAndSaveSnapshot).mockResolvedValueOnce(dlr).mockResolvedValueOnce(wdw);
        const response = await GET(new Request('http://localhost/api/cron/save'));
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual({ success, DLR: dlr, WDW: wdw });
    });
});
