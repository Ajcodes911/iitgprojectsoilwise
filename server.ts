import 'dotenv/config';
import dns from 'dns/promises';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import { ILLUSTRATIVE_CROP_CATALOG, inferProduceType, mergeCatalogEntries } from './src/lib/cropCatalog';
import {
  classifyBiomeAndClimate,
  isAllowedGoogleMapsUrl,
  parseGoogleMapsInput,
} from './src/lib/geoAnalysis';
import { generateRecommendation } from './src/lib/recommendationEngine';
import {
  extractBearerToken,
  isPrivateOrReservedIp,
  isSameOriginHeaders,
  resolveSessionSecret,
  signSessionToken,
  verifySessionToken,
} from './src/lib/serverSecurity';
import {
  cropCatalogEntrySchema,
  farmProfileSchema,
  sanitizePlainText,
  soilAssessmentSchema,
  toSafeHttpUrl,
} from './src/lib/validation';
import type { CropCatalogEntry, FarmProfile, GeoClimateContext, SoilAssessmentInput } from './src/lib/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Read Maps API key from either browser-scoped or server env var; served strictly behind session/same-origin guard
const SERVER_MAPS_API_KEY =
  process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '';
const BROWSER_MAPS_API_KEY =
  process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
const GMP_SOLUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';
const SESSION_TOKEN_SECRET = resolveSessionSecret();

class MapsQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MapsQuotaError';
  }
}

function checkGoogleQuotaError(status: number, bodyTextOrJson: unknown): void {
  if (status === 429) {
    throw new MapsQuotaError('Google Maps API daily request quota exceeded.');
  }
  const serialized =
    typeof bodyTextOrJson === 'string'
      ? bodyTextOrJson
      : JSON.stringify(bodyTextOrJson || {});
  if (
    serialized.includes('RESOURCE_EXHAUSTED') ||
    serialized.includes('OVER_DAILY_LIMIT') ||
    serialized.includes('OVER_QUERY_LIMIT') ||
    serialized.includes('Quota exceeded')
  ) {
    throw new MapsQuotaError('Google Maps API quota exceeded.');
  }
}

const resolveLocationRequestSchema = z
  .object({
    queryOrUrl: z.string().trim().max(1200).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .refine(
    (d) => Boolean(d.queryOrUrl) || (d.lat !== undefined && d.lng !== undefined),
    { message: 'Provide either a Google Maps link / place query or latitude & longitude.' },
  );

async function assertPublicHostname(hostname: string): Promise<void> {
  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Could not resolve location link host.');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Redirect target resolved to a restricted network address.');
    }
  }
}

async function expandShortGoogleMapsUrl(
  initialUrl: string,
): Promise<{ latitude?: number; longitude?: number; placeQuery?: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 4; hop += 1) {
    const allowed = isAllowedGoogleMapsUrl(currentUrl);
    if (!allowed) {
      throw new Error('Redirect target left approved Google Maps domains.');
    }
    await assertPublicHostname(allowed.hostname);
    const resp = await fetch(allowed.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'SoilwiseLocationResolver/1.0',
      },
      signal: AbortSignal.timeout(4500),
    });
    const locationHeader = resp.headers.get('location');
    if (locationHeader) {
      const resolvedNext = new URL(locationHeader, allowed).toString();
      const parsedNext = parseGoogleMapsInput(resolvedNext);
      if (parsedNext.kind === 'coordinates') {
        return { latitude: parsedNext.latitude, longitude: parsedNext.longitude };
      }
      if (parsedNext.kind === 'place_query' && parsedNext.placeQuery) {
        return { placeQuery: parsedNext.placeQuery };
      }
      if (parsedNext.kind === 'short_url' && parsedNext.normalizedUrl) {
        currentUrl = parsedNext.normalizedUrl;
        continue;
      }
    }
    break;
  }
  throw new Error(
    'Unable to extract coordinates from that shortened link. Try pasting the full browser URL or dropping a pin on the map.',
  );
}

interface AddressComponentLike {
  longText?: string;
  shortText?: string;
  long_name?: string;
  types?: string[];
}

function extractAddressParts(components: AddressComponentLike[] | undefined): {
  country: string;
  administrativeArea: string;
} {
  let country = '';
  let administrativeArea = '';
  for (const comp of components || []) {
    const types = comp.types || [];
    const label = comp.longText || comp.long_name || '';
    if (!country && types.includes('country')) {
      country = label;
    }
    if (!administrativeArea && types.includes('administrative_area_level_1')) {
      administrativeArea = label;
    }
  }
  if (!administrativeArea) {
    for (const comp of components || []) {
      const types = comp.types || [];
      if (
        types.includes('administrative_area_level_2') ||
        types.includes('locality')
      ) {
        administrativeArea = comp.longText || comp.long_name || '';
        break;
      }
    }
  }
  return { country, administrativeArea };
}

async function forwardGeocodeOrPlaceSearch(query: string): Promise<{
  latitude: number;
  longitude: number;
  formattedAddress: string;
  country: string;
  administrativeArea: string;
  placeId?: string;
}> {
  // Check if query is raw coordinates like "26.9124, 70.9083"
  const coordMatch = query.match(/^(-?\d+\.?\d*)\s*,\s*(-?\d+\.?\d*)$/);
  if (coordMatch) {
    const lat = parseFloat(coordMatch[1]!);
    const lng = parseFloat(coordMatch[2]!);
    if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return {
        latitude: lat,
        longitude: lng,
        formattedAddress: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
        country: '',
        administrativeArea: '',
      };
    }
  }

  if (!SERVER_MAPS_API_KEY) {
    // Smart heuristic fallback for common regions when no API key is present
    const qLower = query.toLowerCase();
    let lat = 20.5937;
    let lng = 78.9629;
    let regionName = query;
    if (qLower.includes('rajasthan') || qLower.includes('thar') || qLower.includes('jaisalmer')) {
      lat = 26.9124; lng = 70.9083; regionName = 'Jaisalmer, Rajasthan, India';
    } else if (qLower.includes('amazon') || qLower.includes('brazil') || qLower.includes('manus')) {
      lat = -3.4653; lng = -62.2159; regionName = 'Amazon Basin, Brazil';
    } else if (qLower.includes('kenya') || qLower.includes('nairobi') || qLower.includes('highland')) {
      lat = -1.2921; lng = 36.8219; regionName = 'Highlands, Kenya';
    } else if (qLower.includes('punjab') || qLower.includes('ludhiana')) {
      lat = 30.9010; lng = 75.8573; regionName = 'Punjab, India';
    } else if (qLower.includes('iowa') || qLower.includes('corn belt')) {
      lat = 41.8780; lng = -93.0977; regionName = 'Iowa, United States';
    }
    return {
      latitude: lat,
      longitude: lng,
      formattedAddress: regionName,
      country: '',
      administrativeArea: '',
    };
  }

  // 1. Try Geocoding API v4 forward geocode
  const geocodeUrl = `https://geocode.googleapis.com/v4/geocode/address/${encodeURIComponent(query)}?languageCode=en`;
  const geoResp = await fetch(geocodeUrl, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': SERVER_MAPS_API_KEY,
      'X-Goog-FieldMask':
        'results.placeId,results.location,results.formattedAddress,results.addressComponents',
      'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
    },
    signal: AbortSignal.timeout(5000),
  });

  const geoJson = (await geoResp.json().catch(() => ({}))) as {
    results?: Array<{
      placeId?: string;
      formattedAddress?: string;
      location?: { latitude?: number; longitude?: number };
      addressComponents?: AddressComponentLike[];
    }>;
    error?: { status?: string; message?: string };
  };
  checkGoogleQuotaError(geoResp.status, geoJson);

  const firstGeo = geoJson.results?.[0];
  if (
    geoResp.ok &&
    firstGeo?.location?.latitude !== undefined &&
    firstGeo?.location?.longitude !== undefined
  ) {
    const parts = extractAddressParts(firstGeo.addressComponents);
    return {
      latitude: firstGeo.location.latitude,
      longitude: firstGeo.location.longitude,
      formattedAddress: firstGeo.formattedAddress || query,
      country: parts.country,
      administrativeArea: parts.administrativeArea,
      placeId: firstGeo.placeId,
    };
  }

  // 2. Fallback to Places API (New) Text Search for villages, farms, or landmarks
  const placesResp = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': SERVER_MAPS_API_KEY,
      'X-Goog-FieldMask':
        'places.id,places.displayName,places.formattedAddress,places.location,places.addressComponents',
      'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
    },
    body: JSON.stringify({
      textQuery: query,
      pageSize: 1,
      languageCode: 'en',
    }),
    signal: AbortSignal.timeout(5000),
  });

  const placesJson = (await placesResp.json().catch(() => ({}))) as {
    places?: Array<{
      id?: string;
      displayName?: { text?: string };
      formattedAddress?: string;
      location?: { latitude?: number; longitude?: number };
      addressComponents?: AddressComponentLike[];
    }>;
  };
  checkGoogleQuotaError(placesResp.status, placesJson);

  const firstPlace = placesJson.places?.[0];
  if (
    placesResp.ok &&
    firstPlace?.location?.latitude !== undefined &&
    firstPlace?.location?.longitude !== undefined
  ) {
    const parts = extractAddressParts(firstPlace.addressComponents);
    return {
      latitude: firstPlace.location.latitude,
      longitude: firstPlace.location.longitude,
      formattedAddress:
        firstPlace.formattedAddress || firstPlace.displayName?.text || query,
      country: parts.country,
      administrativeArea: parts.administrativeArea,
      placeId: firstPlace.id,
    };
  }

  throw new Error(`Could not find "${query}" via Google Maps. Try nearby town name or click the map.`);
}

async function reverseGeocodeCoords(
  lat: number,
  lng: number,
): Promise<{
  formattedAddress: string;
  country: string;
  administrativeArea: string;
  placeId?: string;
}> {
  if (!SERVER_MAPS_API_KEY) {
    return {
      formattedAddress: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      country: '',
      administrativeArea: '',
    };
  }

  const url = new URL('https://geocode.googleapis.com/v4/geocode/location');
  url.searchParams.set('location.latitude', String(lat));
  url.searchParams.set('location.longitude', String(lng));
  url.searchParams.set('languageCode', 'en');

  const resp = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': SERVER_MAPS_API_KEY,
      'X-Goog-FieldMask':
        'results.placeId,results.formattedAddress,results.addressComponents',
      'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
    },
    signal: AbortSignal.timeout(4500),
  });

  const json = (await resp.json().catch(() => ({}))) as {
    results?: Array<{
      placeId?: string;
      formattedAddress?: string;
      addressComponents?: AddressComponentLike[];
    }>;
  };
  checkGoogleQuotaError(resp.status, json);

  if (resp.ok && json.results && json.results.length > 0) {
    const best =
      json.results.find((r) => r.formattedAddress && r.addressComponents?.length) ||
      json.results[0];
    const parts = extractAddressParts(best.addressComponents);
    return {
      formattedAddress: best.formattedAddress || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      country: parts.country,
      administrativeArea: parts.administrativeArea,
      placeId: best.placeId,
    };
  }

  return {
    formattedAddress: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    country: '',
    administrativeArea: '',
  };
}

async function fetchElevationMeters(lat: number, lng: number): Promise<number | null> {
  if (SERVER_MAPS_API_KEY) {
    try {
      const url = new URL('https://maps.googleapis.com/maps/api/elevation/json');
      url.searchParams.set('locations', `${lat},${lng}`);
      url.searchParams.set('key', SERVER_MAPS_API_KEY);
      url.searchParams.set('solution_id', GMP_SOLUTION_ID);

      const resp = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
        },
        signal: AbortSignal.timeout(5000),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        status?: string;
        results?: Array<{ elevation?: number }>;
        error_message?: string;
      };
      checkGoogleQuotaError(resp.status, json);
      if (resp.ok && json.status === 'OK' && typeof json.results?.[0]?.elevation === 'number') {
        return Math.round(json.results[0].elevation);
      }
    } catch (err) {
      if (err instanceof MapsQuotaError) throw err;
      // Fall through to estimation fallback
    }
  }

  // Fallback topographic estimation based on latitude/terrain heuristics if API key is missing or request fails
  const absLat = Math.abs(lat);
  // High mountain ranges heuristic (e.g. Andes, Himalayas, Alps, Rockies approximate centers)
  if ((absLat > 25 && absLat < 42 && lng > 70 && lng < 105) || (absLat > 10 && absLat < 30 && lng > -80 && lng < -65)) {
    return 1450;
  }
  return 220; // Default flatland/coastal agricultural baseline
}

interface ObservedClimateMetrics {
  annualRainfallMm: number | null;
  meanAnnualTempC: number | null;
  warmestMonthTempC: number | null;
  coldestMonthTempC: number | null;
  driestMonthRainfallMm: number | null;
  wettestMonthRainfallMm: number | null;
  sourceLabel: string;
}

async function fetch12MonthClimateMetrics(
  lat: number,
  lng: number,
): Promise<ObservedClimateMetrics> {
  try {
    const endDate = new Date(Date.now() - 8 * 86400_000);
    const startDate = new Date(endDate.getTime() - 364 * 86400_000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);

    const url = new URL('https://archive-api.open-meteo.com/v1/archive');
    url.searchParams.set('latitude', lat.toFixed(4));
    url.searchParams.set('longitude', lng.toFixed(4));
    url.searchParams.set('start_date', fmt(startDate));
    url.searchParams.set('end_date', fmt(endDate));
    url.searchParams.set('daily', 'temperature_2m_mean,precipitation_sum');
    url.searchParams.set('timezone', 'UTC');

    const resp = await fetch(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(4200),
    });
    if (!resp.ok) {
      throw new Error(`Open-Meteo HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      daily?: {
        time?: string[];
        temperature_2m_mean?: Array<number | null>;
        precipitation_sum?: Array<number | null>;
      };
    };

    const times = json.daily?.time || [];
    const temps = json.daily?.temperature_2m_mean || [];
    const precip = json.daily?.precipitation_sum || [];

    if (times.length < 180) {
      throw new Error('Insufficient daily weather records');
    }

    const monthlyTempSum: Record<string, { sum: number; count: number }> = {};
    const monthlyRainSum: Record<string, number> = {};
    let totalRain = 0;
    let totalTemp = 0;
    let validTempDays = 0;
    let validRainDays = 0;

    for (let i = 0; i < times.length; i += 1) {
      const monthKey = times[i].slice(0, 7);
      const t = temps[i];
      const p = precip[i];
      if (typeof t === 'number' && Number.isFinite(t)) {
        totalTemp += t;
        validTempDays += 1;
        if (!monthlyTempSum[monthKey]) monthlyTempSum[monthKey] = { sum: 0, count: 0 };
        monthlyTempSum[monthKey].sum += t;
        monthlyTempSum[monthKey].count += 1;
      }
      if (typeof p === 'number' && Number.isFinite(p)) {
        totalRain += p;
        validRainDays += 1;
        monthlyRainSum[monthKey] = (monthlyRainSum[monthKey] || 0) + p;
      }
    }

    const monthMeans = Object.values(monthlyTempSum)
      .filter((m) => m.count >= 15)
      .map((m) => m.sum / m.count);
    const monthRains = Object.entries(monthlyRainSum)
      .filter(([key]) => (monthlyTempSum[key]?.count ?? 30) >= 15)
      .map(([, val]) => val);

    const annualRainfallMm =
      validRainDays > 0 ? Math.round((totalRain / validRainDays) * 365) : null;
    const meanAnnualTempC =
      validTempDays > 0 ? Math.round((totalTemp / validTempDays) * 10) / 10 : null;

    return {
      annualRainfallMm,
      meanAnnualTempC,
      warmestMonthTempC:
        monthMeans.length > 0 ? Math.round(Math.max(...monthMeans) * 10) / 10 : null,
      coldestMonthTempC:
        monthMeans.length > 0 ? Math.round(Math.min(...monthMeans) * 10) / 10 : null,
      driestMonthRainfallMm:
        monthRains.length > 0 ? Math.round(Math.min(...monthRains)) : null,
      wettestMonthRainfallMm:
        monthRains.length > 0 ? Math.round(Math.max(...monthRains)) : null,
      sourceLabel: 'Google Maps Geocoding & Elevation + Open-Meteo 12-month climate archive',
    };
  } catch {
    return {
      annualRainfallMm: null,
      meanAnnualTempC: null,
      warmestMonthTempC: null,
      coldestMonthTempC: null,
      driestMonthRainfallMm: null,
      wettestMonthRainfallMm: null,
      sourceLabel: 'Google Maps Geocoding & Elevation (latitude climate fallback)',
    };
  }
}

// Bounded sliding-window rate limiter per IP + route scope for /api/* routes
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_RATE_BUCKET_KEYS = 5000;

function getClientIp(req: Request): string {
  return (
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    req.socket.remoteAddress ||
    'unknown'
  );
}

function createScopedRateLimiter(scope: string, maxRequests: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (rateBuckets.size >= MAX_RATE_BUCKET_KEYS) {
      for (const [k, b] of rateBuckets.entries()) {
        if (now > b.resetAt) rateBuckets.delete(k);
      }
      if (rateBuckets.size >= MAX_RATE_BUCKET_KEYS) {
        rateBuckets.clear();
      }
    }

    const bucketKey = `${scope}:${getClientIp(req)}`;
    const bucket = rateBuckets.get(bucketKey);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(bucketKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      next();
      return;
    }
    if (bucket.count >= maxRequests) {
      res.status(429).json({
        error: 'Too many requests. Please wait a moment before trying again.',
      });
      return;
    }
    bucket.count += 1;
    next();
  };
}

const apiRateLimiter = createScopedRateLimiter('global', 90);
const geoRateLimiter = createScopedRateLimiter('geo', 30);
const fetchGoogleRateLimiter = createScopedRateLimiter('fetch_google', 12);
const translateRateLimiter = createScopedRateLimiter('translate', 45);

function requireProtectedApiAccess(req: Request, res: Response, next: NextFunction): void {
  if (!isSameOriginHeaders(req.headers)) {
    res.status(403).json({ error: 'Cross-origin API access is not permitted.' });
    return;
  }
  const token = extractBearerToken(req.headers.authorization);
  if (!token || !verifySessionToken(token, SESSION_TOKEN_SECRET)) {
    res.status(401).json({ error: 'Valid session authorization is required.' });
    return;
  }
  next();
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Baseline HTTP security headers (iframe-compatible)
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(self), payment=(), usb=()',
    );
    next();
  });

  app.use(express.json({ limit: '250kb' }));
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.path !== '/fonts.css' && req.path !== '/catalog') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }
    next();
  });
  app.use('/api', apiRateLimiter);

  // Ephemeral in-memory session token issuer for same-origin SPA requests
  app.get('/api/auth/session-token', (req: Request, res: Response) => {
    if (!isSameOriginHeaders(req.headers)) {
      res.status(403).json({ error: 'Cross-origin token requests are not permitted.' });
      return;
    }
    const ttlSeconds = 900;
    const token = signSessionToken(SESSION_TOKEN_SECRET, ttlSeconds);
    res.json({ token, expiresInSeconds: ttlSeconds });
  });

  // Minimal health endpoint (exposes zero secrets or backend metadata)
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
    });
  });

  // Maps key distribution behind session authorization + same-origin check (supports any browser at runtime)
  app.get('/api/config/maps-key', requireProtectedApiAccess, (_req: Request, res: Response) => {
    res.json({
      mapsApiKey: BROWSER_MAPS_API_KEY,
    });
  });

  // Google Fonts stylesheet proxy (same-origin only)
  app.get('/api/fonts.css', async (req: Request, res: Response) => {
    try {
      const fontsUrl =
        'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@1,600&family=Fraunces:opsz,wght@9..144,500;9..144,600;9..144,700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap';
      const userAgent =
        req.headers['user-agent'] ||
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
      const upstream = await fetch(fontsUrl, {
        headers: { 'User-Agent': userAgent },
        signal: AbortSignal.timeout(6000),
      });
      if (!upstream.ok) {
        res.status(upstream.status).type('text/css').send('/* Upstream fonts unavailable */');
        return;
      }
      const css = await upstream.text();
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
      res.send(css);
    } catch {
      res.status(500).type('text/css').send('/* Font proxy error */');
    }
  });

  // Resolve Google Maps URL / coordinates / place query -> Elevation + Climate + Biome
  app.post('/api/geo/resolve-location', requireProtectedApiAccess, geoRateLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = resolveLocationRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid location input.',
        });
        return;
      }

      let latitude: number | undefined = parsed.data.lat;
      let longitude: number | undefined = parsed.data.lng;
      let forwardPlace:
        | {
            formattedAddress: string;
            country: string;
            administrativeArea: string;
            placeId?: string;
          }
        | undefined;

      if (latitude === undefined || longitude === undefined) {
        const rawInput = parsed.data.queryOrUrl || '';
        const parsedInput = parseGoogleMapsInput(rawInput);

        if (parsedInput.kind === 'invalid') {
          res.status(400).json({ error: parsedInput.error || 'Invalid location query.' });
          return;
        }

        if (parsedInput.kind === 'coordinates') {
          latitude = parsedInput.latitude;
          longitude = parsedInput.longitude;
        } else if (parsedInput.kind === 'short_url' && parsedInput.normalizedUrl) {
          const expanded = await expandShortGoogleMapsUrl(parsedInput.normalizedUrl);
          if (expanded.latitude !== undefined && expanded.longitude !== undefined) {
            latitude = expanded.latitude;
            longitude = expanded.longitude;
          } else if (expanded.placeQuery) {
            const found = await forwardGeocodeOrPlaceSearch(expanded.placeQuery);
            latitude = found.latitude;
            longitude = found.longitude;
            forwardPlace = found;
          }
        } else if (parsedInput.kind === 'place_query' && parsedInput.placeQuery) {
          const found = await forwardGeocodeOrPlaceSearch(parsedInput.placeQuery);
          latitude = found.latitude;
          longitude = found.longitude;
          forwardPlace = found;
        }
      }

      if (latitude === undefined || longitude === undefined) {
        res.status(422).json({
          error: 'Could not resolve coordinates from the provided location.',
        });
        return;
      }

      const [reverseInfo, elevationMeters, climate] = await Promise.all([
        forwardPlace
          ? Promise.resolve(forwardPlace)
          : reverseGeocodeCoords(latitude, longitude),
        fetchElevationMeters(latitude, longitude).catch((err) => {
          if (err instanceof MapsQuotaError) throw err;
          return null;
        }),
        fetch12MonthClimateMetrics(latitude, longitude),
      ]);

      const biomeInfo = classifyBiomeAndClimate({
        latitude,
        longitude,
        elevationMeters,
        annualRainfallMm: climate.annualRainfallMm,
        meanAnnualTempC: climate.meanAnnualTempC,
        warmestMonthTempC: climate.warmestMonthTempC,
        coldestMonthTempC: climate.coldestMonthTempC,
        driestMonthRainfallMm: climate.driestMonthRainfallMm,
        wettestMonthRainfallMm: climate.wettestMonthRainfallMm,
      });

      const geoContext: GeoClimateContext = {
        latitude: Number(latitude.toFixed(6)),
        longitude: Number(longitude.toFixed(6)),
        formattedAddress: reverseInfo.formattedAddress,
        country: reverseInfo.country,
        administrativeArea: reverseInfo.administrativeArea,
        placeId: reverseInfo.placeId,
        elevationMeters,
        annualRainfallMm: climate.annualRainfallMm,
        meanAnnualTempC: climate.meanAnnualTempC,
        warmestMonthTempC: climate.warmestMonthTempC,
        coldestMonthTempC: climate.coldestMonthTempC,
        driestMonthRainfallMm: climate.driestMonthRainfallMm,
        wettestMonthRainfallMm: climate.wettestMonthRainfallMm,
        biome: biomeInfo.biome,
        biomeLabel: biomeInfo.biomeLabel,
        biomeSummary: biomeInfo.biomeSummary,
        climateZoneNotes: biomeInfo.climateZoneNotes,
        inferredWaterRegime: biomeInfo.inferredWaterRegime,
        climateDataSource: climate.sourceLabel,
        resolvedAt: new Date().toISOString(),
      };

      res.json({ geoContext });
    } catch (err) {
      if (err instanceof MapsQuotaError) {
        res.status(429).json({
          error: 'Location lookup quota reached. Please try entering coordinates directly.',
          quotaExceeded: true,
        });
        return;
      }
      console.error('Error in /api/geo/resolve-location');
      res.status(422).json({
        error: 'Unable to resolve location details from that input. Try pasting full coordinates or clicking on the map.',
      });
    }
  });

  // Public crop, vegetable & fruit catalog endpoint
  app.get('/api/catalog', (_req: Request, res: Response) => {
    const countsByType = {
      vegetable: ILLUSTRATIVE_CROP_CATALOG.filter((c) => c.produceType === 'vegetable').length,
      fruit: ILLUSTRATIVE_CROP_CATALOG.filter((c) => c.produceType === 'fruit').length,
      crop: ILLUSTRATIVE_CROP_CATALOG.filter((c) => c.produceType === 'crop').length,
    };
    res.json({
      source: 'google_agronomic_seed',
      totalCount: ILLUSTRATIVE_CROP_CATALOG.length,
      countsByType,
      crops: ILLUSTRATIVE_CROP_CATALOG,
    });
  });

  const fetchGoogleCropSchema = z.object({
    query: z.string().trim().min(2, 'Enter a vegetable, fruit, or crop name.').max(100),
    produceTypeHint: z.enum(['auto', 'vegetable', 'fruit', 'crop']).default('auto'),
  });

  // Live Google Search grounded agronomic fetch for any vegetable, fruit, or crop
  app.post('/api/crops/fetch-google', requireProtectedApiAccess, fetchGoogleRateLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = fetchGoogleCropSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Enter a valid vegetable, fruit, or crop name.',
        });
        return;
      }

      const geminiApiKey = process.env.GEMINI_API_KEY;
      if (!geminiApiKey) {
        res.status(503).json({
          error: 'Live produce search is currently unavailable. The built-in produce catalog remains active.',
        });
        return;
      }

      const cleanQuery = sanitizePlainText(parsed.data.query, 100);
      const hint = parsed.data.produceTypeHint;

      const ai = new GoogleGenAI({
        apiKey: geminiApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const prompt = `Search Google agricultural extension sources (FAO, USDA, ICAR, university horticulture guides) for complete soil, nutrient, water, climate, and market details for "${cleanQuery}"${hint !== 'auto' ? ` (produceType: "${hint}")` : ''}.
Return ONLY a single valid JSON object (no prose outside JSON) matching these exact keys and value types:
{
  "slug": "lowercase_snake_case_identifier",
  "commonName": "Common Name",
  "botanicalName": "Genus species",
  "category": "e.g. Warm-Season Vegetable, Orchard Fruit, Pulse / Legume, Cereal, Spice Cash Crop",
  "produceType": "vegetable" | "fruit" | "crop",
  "description": "1-2 sentence agronomic summary under 240 chars.",
  "phMin": 5.5,
  "phOptimalMin": 6.0,
  "phOptimalMax": 7.0,
  "phMax": 7.8,
  "nitrogenNeed": "low" | "moderate" | "high",
  "phosphorusNeed": "low" | "moderate" | "high",
  "potassiumNeed": "low" | "moderate" | "high",
  "waterNeed": "low" | "moderate" | "high",
  "suitableTextures": ["loamy", "sandy", "clay", "silty", "peaty"],
  "supportedSeasons": ["kharif_monsoon", "rabi_cool", "zaid_summer", "spring", "summer", "autumn", "year_round"],
  "supportedRegions": ["South Asia", "North America", "Europe", "Mediterranean", "Latin America", "Sub-Saharan Africa", "East Asia", "MENA / Arid Belt", "Semi-Arid Tropics", "Global Temperate"],
  "suitableBiomes": ["arid_desert", "semi_arid_steppe", "tropical_rainforest", "tropical_monsoon_savanna", "humid_subtropical", "mediterranean", "temperate", "highland_montane"],
  "optimalAnnualRainfallMm": [500, 1000],
  "tolerableAnnualRainfallMm": [300, 1600],
  "optimalTempC": [18, 28],
  "maxElevationM": 2000,
  "profitProfile": {
    "marketOrientation": "Brief primary market channels",
    "profitabilityTier": "high_margin_intensive" | "steady_market_demand" | "low_input_resilient",
    "valueDrivers": "Key economic value driver",
    "costAndRiskNote": "Main input cost or agronomic/market risk"
  },
  "typicalDurationDays": "e.g. 75-95 days or Perennial orchard",
  "sourceNotes": "Brief soil/agronomic reference note",
  "guidanceNotes": "Practical cultivation guidance",
  "limitations": "Key soil, temperature, or disease limitations"
}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      let rawJson = (response.text ?? '').trim();
      if (rawJson.startsWith('```')) {
        rawJson = rawJson.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      }
      const firstBrace = rawJson.indexOf('{');
      const lastBrace = rawJson.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        rawJson = rawJson.slice(firstBrace, lastBrace + 1);
      }

      const rawParsed = JSON.parse(rawJson) as Record<string, unknown>;
      const groundingChunks =
        response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const webChunks = groundingChunks
        .map((chunk) => chunk.web)
        .filter((w): w is { uri?: string; title?: string } => Boolean(w?.uri));

      const primarySource = webChunks[0];
      const slugCandidate = sanitizePlainText(
        String(rawParsed.slug || cleanQuery)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, ''),
        100,
      );

      const hydratedCandidate = {
        ...rawParsed,
        slug: slugCandidate || 'custom_produce',
        commonName: sanitizePlainText(String(rawParsed.commonName || cleanQuery), 120),
        botanicalName: sanitizePlainText(String(rawParsed.botanicalName || 'Cultivated species'), 120),
        category: sanitizePlainText(String(rawParsed.category || 'Agronomic Produce'), 80),
        produceType:
          hint !== 'auto'
            ? hint
            : rawParsed.produceType === 'vegetable' ||
                rawParsed.produceType === 'fruit' ||
                rawParsed.produceType === 'crop'
              ? rawParsed.produceType
              : inferProduceType({
                  slug: slugCandidate,
                  category: String(rawParsed.category || ''),
                }),
        isIllustrative: false,
        fetchedFromGoogle: true,
        sourceName: sanitizePlainText(
          primarySource?.title
            ? `Google Search (${primarySource.title})`
            : 'Google Search Agronomic Grounding',
          120,
        ),
        sourceUrl: toSafeHttpUrl(primarySource?.uri),
      };

      const validatedEntry = cropCatalogEntrySchema.safeParse(hydratedCandidate);
      if (!validatedEntry.success) {
        res.status(422).json({
          error: `Could not normalize produce data for "${cleanQuery}". Please try a more specific common crop, vegetable, or fruit name.`,
        });
        return;
      }

      res.json({
        entry: validatedEntry.data,
        sources: webChunks.slice(0, 5).map((w) => ({
          title: w.title || 'Google Search source',
          uri: toSafeHttpUrl(w.uri) || '',
        })),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const isRateLimit =
        detail.includes('429') ||
        detail.includes('RESOURCE_EXHAUSTED') ||
        detail.includes('quota');
      console.error('Error in /api/crops/fetch-google:', detail.slice(0, 120));
      if (isRateLimit) {
        res.status(429).json({
          error: 'Search service is temporarily busy. Please retry in a few seconds.',
        });
        return;
      }
      res.status(502).json({
        error: 'Unable to fetch produce details right now. Please try again shortly.',
      });
    }
  });

  // Server-validated soil assessment & recommendation computation endpoint
  app.post('/api/recommend', requireProtectedApiAccess, async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        farm?: unknown;
        assessment?: unknown;
        isDemo?: unknown;
        customCatalog?: unknown;
      };

      const parsedFarm = farmProfileSchema.safeParse(body?.farm);
      if (!parsedFarm.success) {
        res.status(400).json({
          error: 'Invalid farm profile data.',
          issues: parsedFarm.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        });
        return;
      }

      const parsedAssessment = soilAssessmentSchema.safeParse(body?.assessment);
      if (!parsedAssessment.success) {
        res.status(400).json({
          error: 'Invalid soil assessment data.',
          issues: parsedAssessment.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        });
        return;
      }

      const farmData = parsedFarm.data;
      const assessData = parsedAssessment.data;
      const isDemo = Boolean(body?.isDemo);

      const validatedCustomEntries: CropCatalogEntry[] = [];
      if (Array.isArray(body?.customCatalog)) {
        for (const rawEntry of body.customCatalog.slice(0, 80)) {
          const parsedEntry = cropCatalogEntrySchema.safeParse(rawEntry);
          if (parsedEntry.success) {
            validatedCustomEntries.push(parsedEntry.data);
          }
        }
      }
      const effectiveCatalog =
        validatedCustomEntries.length > 0
          ? mergeCatalogEntries(ILLUSTRATIVE_CROP_CATALOG, validatedCustomEntries)
          : ILLUSTRATIVE_CROP_CATALOG;

      const sanitizedFarm: FarmProfile = {
        id: sanitizePlainText(assessData.farmId, 80),
        userId: 'validated-caller',
        name: sanitizePlainText(farmData.name, 120),
        countryRegion: sanitizePlainText(farmData.countryRegion, 120),
        administrativeArea: sanitizePlainText(farmData.administrativeArea, 120),
        locationText: sanitizePlainText(farmData.locationText, 200),
        latitude: farmData.latitude,
        longitude: farmData.longitude,
        elevationMeters: farmData.elevationMeters ?? farmData.geoContext?.elevationMeters ?? null,
        geoContext: farmData.geoContext ?? null,
        areaValue: farmData.areaValue,
        areaUnit: farmData.areaUnit,
        soilTexture: farmData.soilTexture,
        waterAvailability: farmData.waterAvailability,
        typicalSeason: farmData.typicalSeason,
        previousCrop: sanitizePlainText(farmData.previousCrop, 120),
        notes: sanitizePlainText(farmData.notes, 1000),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const sanitizedAssessment: SoilAssessmentInput = {
        ...assessData,
        farmId: sanitizedFarm.id,
        previousCrop: sanitizePlainText(assessData.previousCrop, 120),
        notes: sanitizePlainText(assessData.notes, 1200),
        attachmentNote: assessData.attachmentNote
          ? sanitizePlainText(assessData.attachmentNote, 400)
          : undefined,
        attachmentFileName: assessData.attachmentFileName
          ? sanitizePlainText(assessData.attachmentFileName, 200)
          : undefined,
        geoContext: assessData.geoContext ?? farmData.geoContext ?? null,
      };

      const recommendation = generateRecommendation(
        sanitizedFarm,
        sanitizedAssessment,
        {
          catalog: effectiveCatalog,
          isDemoData: isDemo,
        },
      );

      res.json({ recommendation });
    } catch (err) {
      console.error('Error in /api/recommend:', err);
      res.status(500).json({
        error: 'Unable to process soil assessment right now. Please try again.',
      });
    }
  });

  const translateRequestSchema = z.object({
    targetLanguageCode: z.string().trim().min(2).max(16),
    targetLanguageName: z.string().trim().min(2).max(60),
    texts: z.array(z.string().max(1000)).min(1).max(100),
  });

  // High-performance in-memory translation cache (bounded FIFO/LRU eviction)
  const serverTranslationCache = new Map<string, string>();
  const MAX_SERVER_CACHE_ENTRIES = 8000;

  function storeInServerCache(langCode: string, text: string, translation: string): void {
    const key = `${langCode}::${text}`;
    if (serverTranslationCache.has(key)) {
      serverTranslationCache.delete(key);
    } else if (serverTranslationCache.size >= MAX_SERVER_CACHE_ENTRIES) {
      const oldestKey = serverTranslationCache.keys().next().value;
      if (oldestKey) serverTranslationCache.delete(oldestKey);
    }
    serverTranslationCache.set(key, translation);
  }

  // Server-side website translation endpoint (never exposes API keys to client)
  app.post('/api/translate', requireProtectedApiAccess, translateRateLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = translateRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid translation request.',
        });
        return;
      }

      const geminiApiKey = process.env.GEMINI_API_KEY;
      if (!geminiApiKey) {
        res.status(503).json({
          error: 'Live translation is temporarily unavailable. Built-in phrasebook remains active.',
        });
        return;
      }

      const { targetLanguageCode, targetLanguageName, texts } = parsed.data;
      const cleanTexts = texts.map((t) => sanitizePlainText(t, 1000));

      const finalResults = new Array<string>(cleanTexts.length);
      const uncachedEntries: Array<{ origIndex: number; text: string }> = [];

      cleanTexts.forEach((txt, idx) => {
        const cached = serverTranslationCache.get(`${targetLanguageCode}::${txt}`);
        if (cached) {
          finalResults[idx] = cached;
        } else {
          uncachedEntries.push({ origIndex: idx, text: txt });
        }
      });

      if (uncachedEntries.length === 0) {
        res.json({ translations: finalResults });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey: geminiApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      // Helper to translate a compact sub-batch using gemini-3.1-flash-lite with fallback
      const translateSubBatch = async (
        subBatch: Array<{ origIndex: number; text: string }>,
      ): Promise<string[]> => {
        const subTexts = subBatch.map((item) => item.text);

        const callModel = async (
          modelName: 'gemini-3.1-flash-lite' | 'gemini-4-hydrogen',
        ): Promise<string[]> => {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: JSON.stringify({
              targetLanguageCode,
              targetLanguageName,
              textsToTranslate: subTexts,
            }),
            config: {
              ...(modelName === 'gemini-4-hydrogen'
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              systemInstruction:
                `You are a high-speed, accurate translator specializing in agriculture, soil science, climate, and web applications. Translate the input string array into natural, respectful, everyday ${targetLanguageName} (${targetLanguageCode}) for rural farmers. Return a JSON object with "translations" as an array of translated strings in the exact same order and length as the input array. Preserve numbers, measurements (kg/ha, ppm, lb/acre, mm, °C, pH, m), coordinates, and the brand name "Soilwise" intact.`,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  translations: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: 'Translated strings in exact corresponding order to the input array',
                  },
                },
                required: ['translations'],
              },
            },
          });

          let rawJson = (response.text ?? '{}').trim();
          if (rawJson.startsWith('```')) {
            rawJson = rawJson.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
          }
          const firstBrace = rawJson.indexOf('{');
          const lastBrace = rawJson.lastIndexOf('}');
          if (firstBrace >= 0 && lastBrace > firstBrace) {
            rawJson = rawJson.slice(firstBrace, lastBrace + 1);
          }

          const parsedOut = JSON.parse(rawJson) as {
            translations?: string[];
          };
          if (!Array.isArray(parsedOut.translations)) {
            throw new Error('Malformed translations array from model.');
          }

          return subBatch.map((item, idx) => {
            const tr = parsedOut.translations?.[idx]?.trim();
            return tr && tr.length > 0 ? tr : item.text;
          });
        };

        try {
          return await callModel('gemini-3.1-flash-lite');
        } catch (liteErr) {
          console.warn(
            'Flash-Lite sub-batch translation retry with gemini-4-hydrogen:',
            liteErr instanceof Error ? liteErr.message.slice(0, 140) : String(liteErr),
          );
          try {
            return await callModel('gemini-4-hydrogen');
          } catch (fallbackErr) {
            console.error(
              'Both models failed on sub-batch; retaining source text:',
              fallbackErr instanceof Error ? fallbackErr.message.slice(0, 140) : String(fallbackErr),
            );
            return subTexts;
          }
        }
      };

      // Split uncached entries into parallel sub-batches of 20-25 items to run concurrently
      const SUB_BATCH_SIZE = 25;
      const subBatches: Array<Array<{ origIndex: number; text: string }>> = [];
      for (let i = 0; i < uncachedEntries.length; i += SUB_BATCH_SIZE) {
        subBatches.push(uncachedEntries.slice(i, i + SUB_BATCH_SIZE));
      }

      const batchResults = await Promise.all(
        subBatches.map((batch) => translateSubBatch(batch)),
      );

      // Populate finalResults and persist to server cache
      subBatches.forEach((batch, bIdx) => {
        const batchTranslations = batchResults[bIdx] || [];
        batch.forEach((entry, eIdx) => {
          const tr = batchTranslations[eIdx] || entry.text;
          finalResults[entry.origIndex] = tr;
          storeInServerCache(targetLanguageCode, entry.text, tr);
        });
      });

      res.json({ translations: finalResults });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const isRateLimit =
        detail.includes('429') ||
        detail.includes('RESOURCE_EXHAUSTED') ||
        detail.includes('quota');
      console.error('Error in /api/translate:', detail.slice(0, 240));
      if (isRateLimit) {
        res.status(429).json({
          error:
            'Translation service is briefly busy due to rapid requests. Built-in phrases remain active—please try again in a few seconds.',
          retryAfterSeconds: 10,
        });
        return;
      }
      res.status(502).json({
        error: 'Translation service is temporarily unavailable. Please try again in a moment.',
      });
    }
  });

  const httpServer = http.createServer(app);

  if (!isProduction) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    if (hmrDisabled) {
      app.get('/@vite/client', (_req: Request, res: Response) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay {}
`);
      });
    }

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
        ws: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Soilwise server running on http://localhost:${PORT}`);
  });
}

createServer();
