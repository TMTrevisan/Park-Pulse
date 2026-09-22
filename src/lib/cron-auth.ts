import { timingSafeEqual } from "node:crypto";

export function isCronAuthorized(request: Request): boolean {
    const secret = process.env.CRON_SECRET;
    if (!secret) return false;

    const authorization = request.headers.get("authorization");
    if (!authorization) return false;

    const actual = Buffer.from(authorization);
    const expected = Buffer.from(`Bearer ${secret}`);
    if (actual.length !== expected.length) return false;

    return timingSafeEqual(actual, expected);
}
