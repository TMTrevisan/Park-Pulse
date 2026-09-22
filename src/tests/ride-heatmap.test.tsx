import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RideHeatmap } from '@/components/dashboard/RideHeatmap';

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

it('uses seven park-local days and updates columns when the resort changes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T06:30:00Z'));
    const { rerender } = render(<RideHeatmap rideId="ride" history={[]} resort="WDW" />);
    expect(screen.getByText('Jan 9')).toBeInTheDocument();
    expect(screen.getByText('Jan 15')).toBeInTheDocument();
    expect(screen.queryByText('Jan 8')).not.toBeInTheDocument();

    rerender(<RideHeatmap rideId="ride" history={[]} resort="DLR" />);
    expect(screen.getByText('Jan 8')).toBeInTheDocument();
    expect(screen.getByText('Jan 14')).toBeInTheDocument();
    expect(screen.queryByText('Jan 15')).not.toBeInTheDocument();
});
