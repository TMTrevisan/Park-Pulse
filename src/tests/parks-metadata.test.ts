import { describe, expect, it } from "vitest";
import { getLand, getTicketClass, getParkLocalDayKey, LAND_CENTROIDS } from "@/lib/parks";

import rideCoords from "@/lib/ride-coords.json";

describe("ride metadata mapping", () => {
    it("resolves known Disneyland attractions", () => {
        expect(getLand("Haunted Mansion", "DLR", "ride-1")).toBe("New Orleans Square");
        expect(getTicketClass("Indiana Jones Adventure", "DLR", "ride-2")).toBe("E");
    });

    it("resolves known Walt Disney World attractions", () => {
        expect(getLand("Space Mountain", "WDW", "ride-3")).toBe("Tomorrowland");
        expect(getTicketClass("Kilimanjaro Safaris", "WDW", "ride-4")).toBe("D");
    });

    it("always returns a non-empty land and ticket for unknown attractions", () => {
        const land = getLand("Completely Unknown Ride Name", "WDW", "unknown");
        const ticket = getTicketClass("Completely Unknown Ride Name", "WDW", "unknown");

        expect(land.length).toBeGreaterThan(0);
        expect(land).not.toBe("—");
        expect(ticket).toMatch(/^[ABCDE]$/);
    });
});

describe("park-local calendar days", () => {
    it("uses each coast's date around midnight, regardless of input type", () => {
        const instant = '2026-01-15T06:30:00Z';
        for (const date of [instant, new Date(instant), Date.parse(instant)]) {
            expect(getParkLocalDayKey(date, 'DLR')).toBe('2026-01-14');
            expect(getParkLocalDayKey(date, 'WDW')).toBe('2026-01-15');
        }
    });

    it.each([
        ['DLR', '2026-01-15T08:00:00Z'],
        ['WDW', '2026-01-15T05:00:00Z'],
    ] as const)("changes day at midnight in %s", (resort, midnight) => {
        expect(getParkLocalDayKey(Date.parse(midnight) - 1, resort)).toBe('2026-01-14');
        expect(getParkLocalDayKey(midnight, resort)).toBe('2026-01-15');
    });
});

describe("resort land centroids", () => {
    it("keeps every land on its resort's coast", () => {
        for (const centroid of Object.values(LAND_CENTROIDS.DLR)) {
            expect(centroid.lat).toBeGreaterThan(33);
            expect(centroid.lng).toBeLessThan(-117);
            expect(centroid.zoom).toBe(17.3);
        }
        for (const centroid of Object.values(LAND_CENTROIDS.WDW)) {
            expect(centroid.lat).toBeLessThan(30);
            expect(centroid.lng).toBeGreaterThan(-82);
            expect(centroid.zoom).toBe(17.3);
        }
        expect(LAND_CENTROIDS.DLR.Tomorrowland.lat).toBeGreaterThan(33);
        expect(LAND_CENTROIDS.WDW.Tomorrowland.lat).toBeLessThan(30);
        expect(LAND_CENTROIDS.WDW['New Orleans Square']).toBeUndefined();
    });

    it("averages the coordinates resolved to a land, including ID overrides", () => {
        const rides = Object.entries(rideCoords).filter(([id, ride]) =>
            ride.lat > 30 && getLand(ride.name, 'DLR', id) === 'New Orleans Square'
        ).map(([, ride]) => ride);
        expect(rides.length).toBeGreaterThan(0);
        expect(LAND_CENTROIDS.DLR['New Orleans Square']).toEqual({
            lat: rides.reduce((sum, ride) => sum + ride.lat, 0) / rides.length,
            lng: rides.reduce((sum, ride) => sum + ride.lng, 0) / rides.length,
            zoom: 17.3,
        });
    });
});
