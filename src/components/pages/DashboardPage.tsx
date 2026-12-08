import React, { useState } from 'react';
import {
  ArrowRight,
  ClipboardPlus,
  LogOut,
  Plus,
  RefreshCw,
  Sprout,
} from 'lucide-react';
import type {
  AreaUnit,
  FarmProfile,
  NutrientUnit,
  SavedAssessmentBundle,
  UserProfile,
} from '../../lib/types';
import type { WorkspaceMode } from '../../lib/dataService';
import { maskEmail, profileUpdateSchema } from '../../lib/validation';
import {
  Button,
  Card,
  EmptyState,
  FormField,
  InlineAlert,
  PageHeader,
  inputBaseClasses,
} from '../ui/Primitives';

interface DashboardPageProps {
  profile: UserProfile;
  farms: FarmProfile[];
  bundles: SavedAssessmentBundle[];
  hasDraftAssessment: boolean;
  mode: WorkspaceMode;
  onStartAssessment: (farmId?: string) => void;
  onResumeDraft: () => void;
  onOpenFarms: () => void;
  onOpenResult: (assessmentId: string) => void;
  onOpenHistory: () => void;
  onSaveProfile: (updates: Partial<UserProfile>) => Promise<void>;
  onResetDemoData: () => void;
  onClearDemoData: () => void;
  onSignOut: () => void;
}

export function DashboardPage({
  profile,
  farms,
  bundles,
  hasDraftAssessment,
  mode,
  onStartAssessment,
  onResumeDraft,
  onOpenFarms,
  onOpenResult,
  onOpenHistory,
  onSaveProfile,
  onResetDemoData,
  onClearDemoData,
  onSignOut,
}: DashboardPageProps) {
  const firstName = profile.fullName?.split(' ')[0] || 'Farmer';
  const mappedClimatesCount = farms.filter((f) => Boolean(f.geoContext)).length;

  const [fullName, setFullName] = useState(profile.fullName);
  const [preferredAreaUnit, setPreferredAreaUnit] = useState<AreaUnit>(
    profile.preferredAreaUnit,
  );
  const [preferredNutrientUnit, setPreferredNutrientUnit] = useState<NutrientUnit>(
    profile.preferredNutrientUnit,
  );
  const [defaultRegion, setDefaultRegion] = useState(profile.defaultRegion);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSaveProfileForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedMsg(null);
    setErrorMsg(null);

    const parsed = profileUpdateSchema.safeParse({
      fullName,
      preferredAreaUnit,
      preferredNutrientUnit,
      defaultRegion,
    });
    if (!parsed.success) {
      setErrorMsg(parsed.error.issues[0]?.message || 'Please check your settings.');
      return;
    }

    setSaving(true);
    try {
      await onSaveProfile(parsed.data);
      setSavedMsg('Display name and default units updated successfully.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Workspace"
        title={`Welcome back, ${firstName}`}
        description="Pin a farm location for biome-matched crops or log lab readings to compare recommendations across seasons."
        action={
          <Button size="lg" onClick={() => onStartAssessment(farms[0]?.id)}>
            <ClipboardPlus className="h-4 w-4" aria-hidden="true" />
            <span>Start a soil assessment</span>
          </Button>
        }
      />

      {/* Continue where you left off (only shown if a real draft exists) */}
      {hasDraftAssessment && (
        <Card padding="sm" className="bg-[#EBF3EC] border border-[#B7D7BD]">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-[#1B4332]">
                Saved assessment draft
              </p>
              <p className="text-sm text-[#48534B]">
                You have an unfinished soil assessment ready to review and submit.
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={onResumeDraft}>
              <span>Continue draft</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
        </Card>
      )}

      {/* Workspace Summary Row */}
      {(farms.length > 0 || bundles.length > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card padding="sm" className="flex items-baseline justify-between gap-4">
            <span className="text-xs font-medium text-[#646F67]">Saved plots</span>
            <span className="font-mono-tabular text-2xl font-semibold text-[#1C241E]">
              {farms.length}
            </span>
          </Card>
          <Card padding="sm" className="flex items-baseline justify-between gap-4">
            <span className="text-xs font-medium text-[#646F67]">Assessments run</span>
            <span className="font-mono-tabular text-2xl font-semibold text-[#1C241E]">
              {bundles.length}
            </span>
          </Card>
          <Card padding="sm" className="flex items-baseline justify-between gap-4">
            <span className="text-xs font-medium text-[#646F67]">Climates mapped</span>
            <span className="font-mono-tabular text-2xl font-semibold text-[#1B4332]">
              {mappedClimatesCount}
            </span>
          </Card>
        </div>
      )}

      {/* Display Name & Default Units Section on Dashboard */}
      <Card padding="lg" className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#DED8CB]">
          <div>
            <h2 className="font-display text-xl font-semibold text-[#1C241E]">
              Display name &amp; default units
            </h2>
            <p className="text-xs text-[#646F67]">
              {mode === 'demo'
                ? 'Local Demo Mode — settings saved in this browser.'
                : `Signed in (${maskEmail(profile.email) || 'authenticated user'})`}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={onSignOut}>
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{mode === 'demo' ? 'Exit demo mode' : 'Sign out'}</span>
          </Button>
        </div>

        {savedMsg && <InlineAlert tone="success">{savedMsg}</InlineAlert>}
        {errorMsg && <InlineAlert tone="error">{errorMsg}</InlineAlert>}

        <form onSubmit={handleSaveProfileForm} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField id="dash-pref-name" label="Display name" required>
              <input
                id="dash-pref-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className={inputBaseClasses}
              />
            </FormField>

            <FormField
              id="dash-pref-region"
              label="Default country or region"
              helper="Pre-fills new farm profiles."
            >
              <input
                id="dash-pref-region"
                type="text"
                value={defaultRegion}
                onChange={(e) => setDefaultRegion(e.target.value)}
                className={inputBaseClasses}
                placeholder="e.g. Karnataka, India"
              />
            </FormField>

            <FormField id="dash-pref-area-unit" label="Default field area unit">
              <select
                id="dash-pref-area-unit"
                value={preferredAreaUnit}
                onChange={(e) =>
                  setPreferredAreaUnit(e.target.value as AreaUnit)
                }
                className={inputBaseClasses}
              >
                <option value="acres">Acres</option>
                <option value="hectares">Hectares</option>
              </select>
            </FormField>

            <FormField id="dash-pref-nutrient-unit" label="Default soil nutrient unit">
              <select
                id="dash-pref-nutrient-unit"
                value={preferredNutrientUnit}
                onChange={(e) =>
                  setPreferredNutrientUnit(e.target.value as NutrientUnit)
                }
                className={inputBaseClasses}
              >
                <option value="kg/ha">kg/ha</option>
                <option value="ppm">ppm (mg/kg)</option>
                <option value="lb/acre">lb/acre</option>
              </select>
            </FormField>
          </div>

          <div className="pt-2 flex justify-end">
            <Button type="submit" loading={saving}>
              Save preferences
            </Button>
          </div>
        </form>

        {mode === 'demo' && (
          <div className="pt-4 border-t border-[#DED8CB] flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[#48534B]">
              Demo workspace controls: restore sample plots or clear data.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onResetDemoData();
                  setSavedMsg('Sample demo farms and assessments restored.');
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Restore sample data</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onClearDemoData();
                  setSavedMsg('Demo workspace cleared.');
                }}
                className="text-[#991B1B] hover:bg-[#FCECEB]"
              >
                Clear demo workspace
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Brand New User Empty State */}
      {farms.length === 0 && bundles.length === 0 ? (
        <EmptyState
          icon={Sprout}
          title="Pin a farm or start a location check"
          description="Paste a Google Maps link or save a plot profile to detect your climate and get 5–10 crop options—even with zero lab soil readings."
          action={
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Button onClick={() => onStartAssessment()}>
                <ClipboardPlus className="h-4 w-4" aria-hidden="true" />
                <span>Quick location assessment</span>
              </Button>
              <Button variant="secondary" onClick={onOpenFarms}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Create farm profile</span>
              </Button>
            </div>
          }
        />
      ) : null}
    </div>
  );
}
