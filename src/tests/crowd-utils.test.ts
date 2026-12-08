import { describe, expect, it } from 'vitest';
import { crowdMetricsForDay } from '@/lib/crowd-utils';

describe('crowdMetricsForDay', () => {
    it.each([
        [19.9, 'Low', 'emerald'],
        [20, 'Moderate', 'amber'],
        [34.9, 'Moderate', 'amber'],
        [35, 'Heavy', 'orange'],
        [49.9, 'Heavy', 'orange'],
        [50, 'Insane', 'rose'],
    ])('classifies %s minutes as %s', (avgWait, severity, color) => {
        const day = { date: '2026-06-01', avgWait, peakAvg: 60, samples: 5 };
        expect(crowdMetricsForDay(day)).toEqual({
            ...day,
            severity,
            score: Math.min(100, Math.round(avgWait * 2)),
            colorClass: expect.stringContaining(`bg-${color}-500/20`),
        });
    });

    it('rounds the score and caps it at 100', () => {
        const day = { date: '2026-06-01', avgWait: 22.4, peakAvg: 70, samples: 10 };
        expect(crowdMetricsForDay(day).score).toBe(45);
        expect(crowdMetricsForDay({ ...day, avgWait: 60 }).score).toBe(100);
    });
});
