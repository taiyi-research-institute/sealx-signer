export interface LandingRouteInput {
    address?: string | null;
    session?: { expire?: number } | null;
    now: number;
    hash?: string;
}

/**
 * Pure landing-route decision run before the router is created. Returns the hash to force
 * ('#/initialize' | '#/login') or '' to leave the current route untouched.
 */
export declare function decideLandingRoute(args: LandingRouteInput): '' | '#/initialize' | '#/login';
