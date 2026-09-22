import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WaitTimeTimeline } from '@/components/charts/WaitTimeTimeline';

vi.mock('recharts', async () => {
    const actual = await vi.importActual<typeof import('recharts')>('recharts');
    return { ...actual, ResponsiveContainer: () => null };
});

afterEach(cleanup);

describe('ride detail statistics', () => {
    it.each([
        [[0, 30], '15', '0'],
        [[0, 0], '0', '0'],
    ])('includes zero-minute waits in %j', (waits, average, minimum) => {
        render(<WaitTimeTimeline
            data={waits.map((waitTime, i) => ({ timestamp: `2026-01-15T18:${i}0:00Z`, waitTime }))}
            currentWait={0}
            isOperating
        />);
        expect(screen.getByText('Daily Avg').parentElement).toHaveTextContent(`${average} MIN`);
        expect(screen.getByText('Daily Low').parentElement).toHaveTextContent(`${minimum} MIN`);
    });
});
