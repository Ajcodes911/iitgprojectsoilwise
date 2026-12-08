import { z } from 'zod';
import type { NutrientUnit } from './types';

export const nutrientUnitSchema = z.enum(['kg/ha', 'ppm', 'lb/acre']);
export const areaUnitSchema = z.enum(['acres', 'hectares']);
export const measurementSourceSchema = z.enum([
  'lab_report',
  'test_kit',
  'farmer_estimate',
  'unknown',
]);
export const soilTextureSchema = z.enum([
  'sandy',
  'loamy',
  'clay',
  'silty',
  'peaty',
  'unknown',
]);
export const waterAvailabilitySchema = z.enum([
  'rainfed_low',
  'rainfed_moderate',
  'rainfed_high',
  'irrigated',
  'unknown',
]);
export const seasonOptionSchema = z.enum([
  'kharif_monsoon',
  'rabi_cool',
  'zaid_summer',
  'spring',
  'summer',
  'autumn',
  'year_round',
  'unknown',
]);

export const biomeTypeSchema = z.enum([
  'arid_desert',
  'semi_arid_steppe',
  'tropical_rainforest',
  'tropical_monsoon_savanna',
  'humid_subtropical',
  'mediterranean',
  'temperate',
  'highland_montane',
  'polar_tundra',
]);

export const assessmentModeSchema = z.enum(['location_quick', 'full_lab']);
export const produceTypeSchema = z.enum(['vegetable', 'fruit', 'crop']);
export const produceFocusSchema = z.enum(['all', 'vegetable', 'fruit', 'crop']);

export const geoClimateContextSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  formattedAddress: z.string().trim().max(300),
  country: z.string().trim().max(120),
  administrativeArea: z.string().trim().max(120),
  placeId: z.string().trim().max(200).optional(),
  elevationMeters: z.number().min(-500).max(9000).nullable(),
  annualRainfallMm: z.number().min(0).max(15000).nullable(),
  meanAnnualTempC: z.number().min(-60).max(60).nullable(),
  warmestMonthTempC: z.number().min(-60).max(60).nullable(),
  coldestMonthTempC: z.number().min(-60).max(60).nullable(),
  driestMonthRainfallMm: z.number().min(0).max(5000).nullable(),
  wettestMonthRainfallMm: z.number().min(0).max(5000).nullable(),
  biome: biomeTypeSchema,
  biomeLabel: z.string().trim().max(120),
  biomeSummary: z.string().trim().max(500),
  climateZoneNotes: z.string().trim().max(500),
  inferredWaterRegime: waterAvailabilitySchema,
  climateDataSource: z.string().trim().max(200),
  resolvedAt: z.string().trim().max(60),
});

/**
 * Sanitizes free-form text by stripping control characters and trimming length.
 * React safely escapes JSX text nodes, and this prevents stray control bytes.
 */
export function sanitizePlainText(input: string, maxLength = 1000): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Validates external URLs and permits only safe http(s) URLs without embedded credentials.
 * Blocks javascript:, data:, vbscript:, and file: schemes.
 */
export function toSafeHttpUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    if (parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/**
 * Masks an email address for UI display so personal details are not exposed on screen.
 */
export function maskEmail(email?: string | null): string {
  if (!email) return '';
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  if (!domain) return '';
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

/**
 * Converts nutrient readings to an approximate kg/ha equivalent for transparent
 * cross-unit comparison.
 * Assumptions:
 * - Standard 15 cm plow-layer bulk soil mass ~ 2,240,000 kg/ha, so 1 ppm ~ 2.24 kg/ha.
 * - 1 lb/acre = 1.12085 kg/ha.
 * Always display the original user-entered unit alongside any interpretation.
 */
export function convertNutrientToKgHa(value: number, unit: NutrientUnit): number {
  if (unit === 'kg/ha') return value;
  if (unit === 'ppm') return Math.round(value * 2.24 * 100) / 100;
  if (unit === 'lb/acre') return Math.round(value * 1.12085 * 100) / 100;
  return value;
}

export const farmProfileSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Please enter a farm or plot name (at least 2 characters).')
      .max(120, 'Farm name must be 120 characters or fewer.'),
    countryRegion: z
      .string()
      .trim()
      .min(2, 'Please enter your country or agricultural region.')
      .max(120, 'Region must be 120 characters or fewer.'),
    administrativeArea: z.string().trim().max(120).default(''),
    locationText: z.string().trim().max(200).default(''),
    latitude: z
      .number()
      .min(-90, 'Latitude must be between -90 and 90.')
      .max(90, 'Latitude must be between -90 and 90.')
      .nullable()
      .default(null),
    longitude: z
      .number()
      .min(-180, 'Longitude must be between -180 and 180.')
      .max(180, 'Longitude must be between -180 and 180.')
      .nullable()
      .default(null),
    elevationMeters: z.number().min(-500).max(9000).nullable().optional(),
    geoContext: geoClimateContextSchema.nullable().optional(),
    areaValue: z
      .number()
      .positive('Field size must be greater than 0.')
      .max(1000000, 'Field size seems unusually large; please check the value.')
      .nullable()
      .default(null),
    areaUnit: areaUnitSchema.default('acres'),
    soilTexture: soilTextureSchema.default('unknown'),
    waterAvailability: waterAvailabilitySchema.default('unknown'),
    typicalSeason: seasonOptionSchema.default('unknown'),
    previousCrop: z.string().trim().max(120).default(''),
    notes: z.string().trim().max(1000).default(''),
  })
  .refine(
    (data) =>
      (data.latitude === null && data.longitude === null) ||
      (data.latitude !== null && data.longitude !== null),
    {
      message: 'Please provide both latitude and longitude, or leave both blank.',
      path: ['latitude'],
    },
  );

export const soilAssessmentSchema = z.object({
  farmId: z.string().min(1, 'Please select a farm profile.'),
  assessmentMode: assessmentModeSchema.optional(),
  produceFocus: produceFocusSchema.optional(),
  testDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Please enter a valid date (YYYY-MM-DD).'),
  nitrogenValue: z
    .number()
    .min(0, 'Nitrogen cannot be negative.')
    .max(2000, 'Nitrogen value exceeds expected range (0–2000). Please check units.')
    .nullable(),
  nitrogenUnit: nutrientUnitSchema,
  nitrogenSource: measurementSourceSchema,
  phosphorusValue: z
    .number()
    .min(0, 'Phosphorus cannot be negative.')
    .max(2000, 'Phosphorus value exceeds expected range (0–2000). Please check units.')
    .nullable(),
  phosphorusUnit: nutrientUnitSchema,
  phosphorusSource: measurementSourceSchema,
  potassiumValue: z
    .number()
    .min(0, 'Potassium cannot be negative.')
    .max(4000, 'Potassium value exceeds expected range (0–4000). Please check units.')
    .nullable(),
  potassiumUnit: nutrientUnitSchema,
  potassiumSource: measurementSourceSchema,
  soilPh: z
    .number()
    .min(2.5, 'Soil pH below 2.5 is outside normal agricultural soil ranges.')
    .max(10.5, 'Soil pH above 10.5 is outside normal agricultural soil ranges.')
    .nullable(),
  phSource: measurementSourceSchema,
  soilTexture: soilTextureSchema,
  waterAvailability: waterAvailabilitySchema,
  season: seasonOptionSchema,
  previousCrop: z.string().trim().max(120).default(''),
  notes: z.string().trim().max(1200).default(''),
  attachmentNote: z.string().trim().max(400).optional(),
  attachmentFileName: z.string().trim().max(200).optional(),
  geoContext: geoClimateContextSchema.nullable().optional(),
});

const knownSoilTextureSchema = z.enum(['sandy', 'loamy', 'clay', 'silty', 'peaty']);
const knownSeasonSchema = z.enum([
  'kharif_monsoon',
  'rabi_cool',
  'zaid_summer',
  'spring',
  'summer',
  'autumn',
  'year_round',
]);
const suitableBiomeSchema = z.enum([
  'arid_desert',
  'semi_arid_steppe',
  'tropical_rainforest',
  'tropical_monsoon_savanna',
  'humid_subtropical',
  'mediterranean',
  'temperate',
  'highland_montane',
]);
const needLevelSchema = z.enum(['low', 'moderate', 'high']);

export const cropCatalogEntrySchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9_]+$/),
  commonName: z.string().trim().min(2).max(120),
  botanicalName: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(80),
  produceType: produceTypeSchema,
  description: z.string().trim().min(5).max(500),
  phMin: z.number().min(2.5).max(10.5),
  phOptimalMin: z.number().min(2.5).max(10.5),
  phOptimalMax: z.number().min(2.5).max(10.5),
  phMax: z.number().min(2.5).max(10.5),
  nitrogenNeed: needLevelSchema,
  phosphorusNeed: needLevelSchema,
  potassiumNeed: needLevelSchema,
  waterNeed: needLevelSchema,
  suitableTextures: z.array(knownSoilTextureSchema).min(1).max(5),
  supportedSeasons: z.array(knownSeasonSchema).min(1).max(7),
  supportedRegions: z.array(z.string().trim().min(2).max(80)).min(1).max(15),
  suitableBiomes: z.array(suitableBiomeSchema).min(1).max(8),
  optimalAnnualRainfallMm: z.tuple([
    z.number().min(0).max(12000),
    z.number().min(0).max(12000),
  ]),
  tolerableAnnualRainfallMm: z.tuple([
    z.number().min(0).max(15000),
    z.number().min(0).max(15000),
  ]),
  optimalTempC: z.tuple([z.number().min(-20).max(55), z.number().min(-20).max(55)]),
  maxElevationM: z.number().min(0).max(6000),
  profitProfile: z.object({
    marketOrientation: z.string().trim().min(2).max(200),
    profitabilityTier: z.enum([
      'high_margin_intensive',
      'steady_market_demand',
      'low_input_resilient',
    ]),
    valueDrivers: z.string().trim().min(2).max(400),
    costAndRiskNote: z.string().trim().min(2).max(400),
  }),
  typicalDurationDays: z.string().trim().min(2).max(120),
  isIllustrative: z.boolean().default(false),
  sourceName: z.string().trim().min(2).max(160),
  sourceUrl: z
    .string()
    .trim()
    .max(500)
    .refine((val) => val === '' || Boolean(toSafeHttpUrl(val)), {
      message: 'Source URL must use http:// or https:// without embedded credentials.',
    })
    .optional(),
  fetchedFromGoogle: z.boolean().optional(),
  sourceNotes: z.string().trim().max(400),
  guidanceNotes: z.string().trim().max(500),
  limitations: z.string().trim().max(500),
});

export const authSignInSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  password: z.string().min(6, 'Password must be at least 6 characters.'),
});

export const authSignUpSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Please enter your name (at least 2 characters).')
    .max(100),
  email: z.string().trim().email('Please enter a valid email address.'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters for account security.')
    .max(128),
});

export const profileUpdateSchema = z.object({
  fullName: z.string().trim().min(1, 'Name cannot be empty.').max(100),
  preferredAreaUnit: areaUnitSchema,
  preferredNutrientUnit: nutrientUnitSchema,
  defaultRegion: z.string().trim().max(120),
});
