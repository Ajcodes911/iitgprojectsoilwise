import { generateRecommendation } from './recommendationEngine';
import type {
  FarmProfile,
  GeoClimateContext,
  RecommendationResult,
  SavedAssessmentBundle,
  SoilAssessmentInput,
  SoilAssessmentRecord,
  UserProfile,
} from './types';
import { farmProfileSchema, sanitizePlainText, soilAssessmentSchema } from './validation';
import { buildDemoBundles, DEMO_FARMS, DEMO_USER } from './demoSeed';
import { supabase } from './supabase';

const DEMO_STORAGE_KEY = 'soilwise_demo_workspace_v1';

export type WorkspaceMode = 'supabase' | 'demo';

interface WorkspaceState {
  profile: UserProfile;
  farms: FarmProfile[];
  bundles: SavedAssessmentBundle[];
}

function getUserStorageKey(userId: string): string {
  return `soilwise_user_workspace_${userId}`;
}

function createInitialDemoState(): WorkspaceState {
  return {
    profile: {
      id: DEMO_USER.id,
      email: DEMO_USER.email,
      fullName: DEMO_USER.fullName,
      preferredAreaUnit: 'acres',
      preferredNutrientUnit: 'kg/ha',
      defaultRegion: 'Karnataka, India',
    },
    farms: DEMO_FARMS,
    bundles: buildDemoBundles(),
  };
}

function loadDemoState(): WorkspaceState {
  try {
    const raw = window.localStorage.getItem(DEMO_STORAGE_KEY);
    if (!raw) {
      const initial = createInitialDemoState();
      window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(initial));
      return initial;
    }
    const parsed = JSON.parse(raw) as WorkspaceState;
    if (!Array.isArray(parsed.farms) || !Array.isArray(parsed.bundles)) {
      const initial = createInitialDemoState();
      window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(initial));
      return initial;
    }
    return parsed;
  } catch {
    return createInitialDemoState();
  }
}

function saveDemoState(state: WorkspaceState): void {
  try {
    window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

const WORKSPACE_ENC_PREFIX = 'swenc1:';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveWorkspaceKey(userId: string): Promise<CryptoKey | null> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    return null;
  }
  const encoder = new TextEncoder();
  const origin = window.location?.origin || 'soilwise-local';
  const baseMaterial = await window.crypto.subtle.importKey(
    'raw',
    encoder.encode(`${userId}::${origin}::soilwise-workspace-v1`),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: encoder.encode(`soilwise-salt-${userId}`),
      iterations: 60000,
      hash: 'SHA-256',
    },
    baseMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptWorkspacePayload(userId: string, jsonText: string): Promise<string> {
  const key = await deriveWorkspaceKey(userId);
  if (!key) return jsonText;
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(jsonText);
  const encrypted = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded,
  );
  return `${WORKSPACE_ENC_PREFIX}${toBase64(iv)}:${toBase64(new Uint8Array(encrypted))}`;
}

async function decryptWorkspacePayload(userId: string, stored: string): Promise<string | null> {
  if (!stored.startsWith(WORKSPACE_ENC_PREFIX)) {
    return stored;
  }
  const key = await deriveWorkspaceKey(userId);
  if (!key) return null;
  const parts = stored.slice(WORKSPACE_ENC_PREFIX.length).split(':');
  if (parts.length !== 2) return null;
  const iv = fromBase64(parts[0]!);
  const cipherBytes = fromBase64(parts[1]!);
  const decrypted = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    cipherBytes,
  );
  return new TextDecoder().decode(decrypted);
}

async function loadUserState(
  userId: string,
  emailHint?: string,
  fullNameHint?: string,
): Promise<WorkspaceState> {
  const cleanEmail = sanitizePlainText(emailHint || '', 200);
  const fallbackName = sanitizePlainText(
    fullNameHint || (cleanEmail ? cleanEmail.split('@')[0] : '') || 'Farmer',
    100,
  );
  const defaultState: WorkspaceState = {
    profile: {
      id: userId,
      email: cleanEmail,
      fullName: fallbackName || 'Farmer',
      preferredAreaUnit: 'acres',
      preferredNutrientUnit: 'kg/ha',
      defaultRegion: '',
    },
    farms: [],
    bundles: [],
  };

  try {
    const key = getUserStorageKey(userId);
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      await saveUserState(userId, defaultState);
      return defaultState;
    }

    const wasUnencrypted = !raw.startsWith(WORKSPACE_ENC_PREFIX);
    const jsonText = await decryptWorkspacePayload(userId, raw);
    if (!jsonText) {
      return defaultState;
    }

    const parsed = JSON.parse(jsonText) as WorkspaceState;
    const loadedState: WorkspaceState = {
      profile: {
        id: userId,
        // Email stays strictly in active auth session memory, never persisted in localStorage
        email: cleanEmail,
        fullName: fullNameHint || parsed.profile?.fullName || 'Farmer',
        preferredAreaUnit: parsed.profile?.preferredAreaUnit || 'acres',
        preferredNutrientUnit: parsed.profile?.preferredNutrientUnit || 'kg/ha',
        defaultRegion: parsed.profile?.defaultRegion || '',
      },
      farms: Array.isArray(parsed.farms) ? parsed.farms : [],
      bundles: Array.isArray(parsed.bundles) ? parsed.bundles : [],
    };

    if (wasUnencrypted) {
      await saveUserState(userId, loadedState);
    }

    return loadedState;
  } catch {
    return defaultState;
  }
}

async function saveUserState(userId: string, state: WorkspaceState): Promise<void> {
  try {
    const key = getUserStorageKey(userId);
    // Strip PII email before sealing into browser storage
    const sanitizedForStorage: WorkspaceState = {
      ...state,
      profile: {
        ...state.profile,
        email: '',
      },
    };
    const serialized = JSON.stringify(sanitizedForStorage);
    const sealed = await encryptWorkspacePayload(userId, serialized);
    window.localStorage.setItem(key, sealed);
  } catch {
    // Ignore storage quota errors
  }
}

// Background sync helpers with Supabase Postgres tables (if tables were created)
async function trySyncFarmToSupabase(farm: FarmProfile): Promise<void> {
  try {
    await supabase.from('farms').upsert({
      id: farm.id,
      user_id: farm.userId,
      name: farm.name,
      country_region: farm.countryRegion,
      administrative_area: farm.administrativeArea,
      location_text: farm.locationText,
      latitude: farm.latitude,
      longitude: farm.longitude,
      elevation_meters: farm.elevationMeters,
      area_value: farm.areaValue,
      area_unit: farm.areaUnit,
      soil_texture: farm.soilTexture,
      water_availability: farm.waterAvailability,
      typical_season: farm.typicalSeason,
      previous_crop: farm.previousCrop,
      notes: farm.notes,
      created_at: farm.createdAt,
      updated_at: farm.updatedAt,
    });
  } catch {
    // Graceful fallback if table does not exist in schema cache
  }
}

async function tryDeleteFarmFromSupabase(farmId: string, userId: string): Promise<void> {
  try {
    await supabase.from('farms').delete().eq('id', farmId).eq('user_id', userId);
  } catch {
    // Graceful fallback
  }
}

async function trySyncAssessmentToSupabase(bundle: SavedAssessmentBundle): Promise<void> {
  try {
    await supabase.from('assessments').upsert({
      id: bundle.assessment.id,
      user_id: bundle.assessment.userId,
      farm_id: bundle.assessment.farmId,
      farm_name: bundle.assessment.farmName,
      farm_region: bundle.assessment.farmRegion,
      bundle_data: bundle,
      created_at: bundle.assessment.createdAt,
    });
  } catch {
    // Graceful fallback
  }
}

async function tryDeleteAssessmentFromSupabase(
  assessmentId: string,
  userId: string,
): Promise<void> {
  try {
    await supabase
      .from('assessments')
      .delete()
      .eq('id', assessmentId)
      .eq('user_id', userId);
  } catch {
    // Graceful fallback
  }
}

export function resetDemoWorkspace(): WorkspaceState {
  const fresh = createInitialDemoState();
  saveDemoState(fresh);
  return fresh;
}

export function clearDemoWorkspaceData(): WorkspaceState {
  const empty: WorkspaceState = {
    profile: {
      id: DEMO_USER.id,
      email: DEMO_USER.email,
      fullName: DEMO_USER.fullName,
      preferredAreaUnit: 'acres',
      preferredNutrientUnit: 'kg/ha',
      defaultRegion: 'Karnataka, India',
    },
    farms: [],
    bundles: [],
  };
  saveDemoState(empty);
  return empty;
}

export function getLocalDemoBackupCounts(): {
  farmsCount: number;
  bundlesCount: number;
} {
  try {
    const raw = window.localStorage.getItem(DEMO_STORAGE_KEY);
    if (!raw) return { farmsCount: 0, bundlesCount: 0 };
    const parsed = JSON.parse(raw) as Partial<WorkspaceState>;
    return {
      farmsCount: Array.isArray(parsed.farms) ? parsed.farms.length : 0,
      bundlesCount: Array.isArray(parsed.bundles) ? parsed.bundles.length : 0,
    };
  } catch {
    return { farmsCount: 0, bundlesCount: 0 };
  }
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sw-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function fetchWorkspaceData(
  mode: WorkspaceMode,
  userId: string,
  emailHint?: string,
  fullNameHint?: string,
): Promise<{
  profile: UserProfile;
  farms: FarmProfile[];
  bundles: SavedAssessmentBundle[];
}> {
  if (mode === 'demo') {
    const state = loadDemoState();
    return {
      profile: state.profile,
      farms: state.farms,
      bundles: state.bundles,
    };
  }

  const state = await loadUserState(userId, emailHint, fullNameHint);

  // Background check for remote cloud tables (if table exists)
  try {
    const { data: remoteFarms, error: farmErr } = await supabase
      .from('farms')
      .select('*')
      .eq('user_id', userId);

    if (!farmErr && Array.isArray(remoteFarms) && remoteFarms.length > 0) {
      const mergedFarms: FarmProfile[] = [...state.farms];
      const existingIds = new Set(mergedFarms.map((f) => f.id));
      for (const rf of remoteFarms) {
        if (!existingIds.has(rf.id)) {
          mergedFarms.push({
            id: rf.id,
            userId: rf.user_id,
            name: rf.name,
            countryRegion: rf.country_region,
            administrativeArea: rf.administrative_area || '',
            locationText: rf.location_text || '',
            latitude: rf.latitude ?? null,
            longitude: rf.longitude ?? null,
            elevationMeters: rf.elevation_meters ?? null,
            areaValue: rf.area_value ?? null,
            areaUnit: rf.area_unit || 'acres',
            soilTexture: rf.soil_texture || 'unknown',
            waterAvailability: rf.water_availability || 'unknown',
            typicalSeason: rf.typical_season || 'unknown',
            previousCrop: rf.previous_crop || '',
            notes: rf.notes || '',
            createdAt: rf.created_at,
            updatedAt: rf.updated_at,
          });
          existingIds.add(rf.id);
        }
      }
      state.farms = mergedFarms;
      await saveUserState(userId, state);
    }
  } catch {
    // Table not created yet or network offline — safe local fallback
  }

  return {
    profile: state.profile,
    farms: state.farms,
    bundles: state.bundles,
  };
}

export async function saveFarmProfile(
  mode: WorkspaceMode,
  userId: string,
  input: Omit<FarmProfile, 'id' | 'userId' | 'createdAt' | 'updatedAt'> & { id?: string },
): Promise<FarmProfile> {
  const parsed = farmProfileSchema.parse(input);
  const now = new Date().toISOString();

  if (mode === 'demo') {
    const state = loadDemoState();
    if (input.id) {
      const idx = state.farms.findIndex((f) => f.id === input.id);
      if (idx === -1) throw new Error('Farm not found in demo workspace.');
      const updated: FarmProfile = {
        ...state.farms[idx],
        ...parsed,
        name: sanitizePlainText(parsed.name, 120),
        countryRegion: sanitizePlainText(parsed.countryRegion, 120),
        administrativeArea: sanitizePlainText(parsed.administrativeArea, 120),
        locationText: sanitizePlainText(parsed.locationText, 200),
        previousCrop: sanitizePlainText(parsed.previousCrop, 120),
        notes: sanitizePlainText(parsed.notes, 1000),
        updatedAt: now,
      };
      state.farms[idx] = updated;
      saveDemoState(state);
      return updated;
    }

    const created: FarmProfile = {
      id: makeUuid(),
      userId,
      ...parsed,
      name: sanitizePlainText(parsed.name, 120),
      countryRegion: sanitizePlainText(parsed.countryRegion, 120),
      administrativeArea: sanitizePlainText(parsed.administrativeArea, 120),
      locationText: sanitizePlainText(parsed.locationText, 200),
      previousCrop: sanitizePlainText(parsed.previousCrop, 120),
      notes: sanitizePlainText(parsed.notes, 1000),
      createdAt: now,
      updatedAt: now,
    };
    state.farms = [created, ...state.farms];
    saveDemoState(state);
    return created;
  }

  const state = await loadUserState(userId);
  const normalizedFields = {
    name: sanitizePlainText(parsed.name, 120),
    countryRegion: sanitizePlainText(parsed.countryRegion, 120),
    administrativeArea: sanitizePlainText(parsed.administrativeArea, 120),
    locationText: sanitizePlainText(parsed.locationText, 200),
    latitude: parsed.latitude ?? null,
    longitude: parsed.longitude ?? null,
    elevationMeters: parsed.elevationMeters ?? parsed.geoContext?.elevationMeters ?? null,
    geoContext: parsed.geoContext ?? null,
    areaValue: parsed.areaValue ?? null,
    areaUnit: parsed.areaUnit,
    soilTexture: parsed.soilTexture,
    waterAvailability: parsed.waterAvailability,
    typicalSeason: parsed.typicalSeason,
    previousCrop: sanitizePlainText(parsed.previousCrop, 120),
    notes: sanitizePlainText(parsed.notes, 1000),
  };

  if (input.id) {
    const idx = state.farms.findIndex((f) => f.id === input.id);
    if (idx !== -1) {
      const updated: FarmProfile = {
        ...state.farms[idx],
        ...normalizedFields,
        updatedAt: now,
      };
      state.farms[idx] = updated;
      await saveUserState(userId, state);
      void trySyncFarmToSupabase(updated);
      return updated;
    }
  }

  const created: FarmProfile = {
    id: makeUuid(),
    userId,
    ...parsed,
    ...normalizedFields,
    createdAt: now,
    updatedAt: now,
  };
  state.farms = [created, ...state.farms];
  await saveUserState(userId, state);
  void trySyncFarmToSupabase(created);
  return created;
}

export async function deleteFarmProfile(
  mode: WorkspaceMode,
  userId: string,
  farmId: string,
): Promise<void> {
  if (mode === 'demo') {
    const state = loadDemoState();
    state.farms = state.farms.filter((f) => f.id !== farmId);
    state.bundles = state.bundles.filter((b) => b.assessment.farmId !== farmId);
    saveDemoState(state);
    return;
  }

  const state = await loadUserState(userId);
  state.farms = state.farms.filter((f) => f.id !== farmId);
  state.bundles = state.bundles.filter((b) => b.assessment.farmId !== farmId);
  await saveUserState(userId, state);
  void tryDeleteFarmFromSupabase(farmId, userId);
}

export async function runAndSaveAssessment(
  mode: WorkspaceMode,
  userId: string,
  farm: FarmProfile,
  input: SoilAssessmentInput,
  attachmentFile?: File | null,
): Promise<SavedAssessmentBundle> {
  const parsed = soilAssessmentSchema.parse(input);
  const now = new Date().toISOString();

  let targetFarm = farm;
  if (!targetFarm.id || targetFarm.id === 'pending-inline-plot') {
    targetFarm = await saveFarmProfile(mode, userId, {
      name: farm.name || 'My Farm Plot',
      countryRegion: farm.countryRegion || 'Global',
      administrativeArea: farm.administrativeArea || '',
      locationText: farm.locationText || '',
      latitude: farm.latitude ?? null,
      longitude: farm.longitude ?? null,
      elevationMeters: farm.elevationMeters ?? null,
      geoContext: farm.geoContext ?? null,
      areaValue: farm.areaValue ?? null,
      areaUnit: farm.areaUnit || 'acres',
      soilTexture: farm.soilTexture || 'unknown',
      waterAvailability: farm.waterAvailability || 'unknown',
      typicalSeason: farm.typicalSeason || 'unknown',
      previousCrop: farm.previousCrop || '',
      notes: farm.notes || '',
    });
  }

  const recommendation = generateRecommendation(targetFarm, {
    ...parsed,
    farmId: targetFarm.id,
  });

  const assessmentId = makeUuid();
  const record: SoilAssessmentRecord = {
    ...parsed,
    id: assessmentId,
    userId,
    farmId: targetFarm.id,
    farmName: targetFarm.name,
    farmRegion: targetFarm.countryRegion,
    produceFocus: (parsed as any).produceFocus ?? 'all',
    previousCrop: sanitizePlainText(parsed.previousCrop, 120),
    notes: sanitizePlainText(parsed.notes, 1200),
    attachmentNote: parsed.attachmentNote ? sanitizePlainText(parsed.attachmentNote, 400) : undefined,
    attachmentFileName: attachmentFile?.name ? sanitizePlainText(attachmentFile.name, 200) : undefined,
    createdAt: now,
    updatedAt: now,
  };

  const finalRec: RecommendationResult = {
    ...recommendation,
    id: `rec-${assessmentId}`,
    assessmentId,
    farmId: targetFarm.id,
    isDemoData: mode === 'demo',
  };

  const bundle: SavedAssessmentBundle = {
    assessment: record,
    recommendation: finalRec,
  };

  if (mode === 'demo') {
    const state = loadDemoState();
    state.bundles = [bundle, ...state.bundles];
    saveDemoState(state);
    return bundle;
  }

  const state = await loadUserState(userId);
  state.bundles = [bundle, ...state.bundles];
  await saveUserState(userId, state);
  void trySyncAssessmentToSupabase(bundle);
  return bundle;
}

export async function deleteAssessmentBundle(
  mode: WorkspaceMode,
  userId: string,
  assessmentId: string,
): Promise<void> {
  if (mode === 'demo') {
    const state = loadDemoState();
    state.bundles = state.bundles.filter((b) => b.assessment.id !== assessmentId);
    saveDemoState(state);
    return;
  }

  const state = await loadUserState(userId);
  state.bundles = state.bundles.filter((b) => b.assessment.id !== assessmentId);
  await saveUserState(userId, state);
  void tryDeleteAssessmentFromSupabase(assessmentId, userId);
}

export async function saveUserProfile(
  mode: WorkspaceMode,
  userId: string,
  updates: Partial<UserProfile>,
): Promise<UserProfile> {
  if (mode === 'demo') {
    const state = loadDemoState();
    state.profile = { ...state.profile, ...updates };
    saveDemoState(state);
    return state.profile;
  }

  const state = await loadUserState(userId);
  state.profile = {
    ...state.profile,
    ...updates,
    fullName: sanitizePlainText(updates.fullName ?? state.profile.fullName ?? 'Farmer', 100),
    defaultRegion: sanitizePlainText(updates.defaultRegion ?? state.profile.defaultRegion ?? '', 120),
  };
  await saveUserState(userId, state);
  return state.profile;
}

export async function backupLocalWorkspaceToSupabase(
  userId: string,
  emailHint?: string,
  fullNameHint?: string,
): Promise<{
  backedUpFarms: number;
  backedUpAssessments: number;
  skippedExisting: number;
}> {
  const localState = loadDemoState();
  const userState = await loadUserState(userId, emailHint, fullNameHint);

  const existingFarmIds = new Set(userState.farms.map((f) => f.id));
  const existingAssessIds = new Set(userState.bundles.map((b) => b.assessment.id));

  let backedUpFarms = 0;
  let backedUpAssessments = 0;
  let skippedExisting = 0;

  for (const farm of localState.farms) {
    if (existingFarmIds.has(farm.id)) {
      skippedExisting += 1;
      continue;
    }
    const syncedFarm = { ...farm, userId };
    userState.farms.push(syncedFarm);
    existingFarmIds.add(farm.id);
    backedUpFarms += 1;
    void trySyncFarmToSupabase(syncedFarm);
  }

  for (const bundle of localState.bundles) {
    if (existingAssessIds.has(bundle.assessment.id)) {
      skippedExisting += 1;
      continue;
    }
    const syncedBundle = {
      assessment: { ...bundle.assessment, userId },
      recommendation: bundle.recommendation,
    };
    userState.bundles.push(syncedBundle);
    existingAssessIds.add(bundle.assessment.id);
    backedUpAssessments += 1;
    void trySyncAssessmentToSupabase(syncedBundle);
  }

  await saveUserState(userId, userState);
  return { backedUpFarms, backedUpAssessments, skippedExisting };
}


export function buildWorkspaceBackupJson(
  profile: UserProfile,
  farms: FarmProfile[],
  bundles: SavedAssessmentBundle[],
  mode: WorkspaceMode,
): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      source: mode === 'supabase' ? 'cloud-account-storage' : 'local-demo-browser',
      profile: {
        fullName: profile.fullName,
        preferredAreaUnit: profile.preferredAreaUnit,
        preferredNutrientUnit: profile.preferredNutrientUnit,
        defaultRegion: profile.defaultRegion,
      },
      farms,
      assessments: bundles,
    },
    null,
    2,
  );
}
