import React from 'react';
import {
  BookOpen,
  HelpCircle,
  Mail,
  Shield,
  Sprout,
  Workflow,
} from 'lucide-react';
import {
  Card,
  PageHeader,
} from '../ui/Primitives';

const HOW_TO_STEPS = [
  {
    step: '01',
    title: 'Create a Farm Plot',
    body: 'Add your farm location, region, and total area. You can pin coordinates or enter regional details manually.',
  },
  {
    step: '02',
    title: 'Run a Soil Assessment',
    body: 'Input your lab test results (pH, Nitrogen, Phosphorus, Potassium) or select an estimate to evaluate crop suitability.',
  },
  {
    step: '03',
    title: 'Review Recommendations',
    body: 'Get instant climate-matched crop options, soil amendment advice, and professional agronomic guidance.',
  },
];

const SOIL_HELP_TOPICS = [
  {
    title: 'Soil pH (2.5 – 10.5)',
    body: 'pH measures whether soil is acidic (below 6.0), neutral (6.0–7.2), or alkaline (above 7.5). Most staple crops absorb phosphorus and micronutrients best between pH 5.8 and 7.2.',
  },
  {
    title: 'Nitrogen (N)',
    body: 'Supports vegetative leaf and stem growth. Because nitrogen moves easily with rain and irrigation, soil test levels change quickly across seasons.',
  },
  {
    title: 'Phosphorus (P)',
    body: 'Essential for early root growth, flowering, and pod/grain set. Review extraction methods with your local agronomist.',
  },
  {
    title: 'Potassium (K)',
    body: 'Strengthens plant stems, drought tolerance, and grain/tuber quality. Returning crop residues helps retain natural potassium.',
  },
  {
    title: 'Units: kg/ha vs ppm vs lb/acre',
    body: 'Standard topsoil depth conversion: 1 ppm (mg/kg) ≈ 2.24 kg/ha, and 1 lb/acre ≈ 1.12 kg/ha.',
  },
  {
    title: 'Lab Report vs. Estimate',
    body: 'Certified laboratory reports provide the most reliable basis for soil decisions and fertilizer planning.',
  },
];

export function SettingsHelpPage() {
  return (
    <div className="space-y-8 max-w-4xl">
      <PageHeader
        kicker="Help &amp; guidance"
        title="Help, Support &amp; Soil Guide"
      />

      {/* Support & Contact Section */}
      <Card padding="lg" className="space-y-4">
        <div className="flex items-center gap-2.5 text-[#1B4332]">
          <HelpCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
          <h2 className="font-display text-xl font-semibold text-[#1C241E]">
            Customer support &amp; assistance
          </h2>
        </div>
        <div className="flex items-center gap-3 bg-[#F5F2EA] border border-[#DED8CB] rounded-xl p-4">
          <Mail className="h-5 w-5 text-[#1B4332] shrink-0" aria-hidden="true" />
          <div>
            <p className="text-xs font-medium text-[#646F67]">Support Email</p>
            <a
              href="mailto:soilwisesupport@gmail.com"
              className="text-sm font-semibold text-[#1B4332] hover:underline"
            >
              soilwisesupport@gmail.com
            </a>
          </div>
        </div>
      </Card>

      {/* How to Use the Application */}
      <section aria-labelledby="how-to-heading" className="space-y-4">
        <div className="flex items-center gap-2 text-[#1B4332]">
          <Workflow className="h-5 w-5 shrink-0" aria-hidden="true" />
          <h2
            id="how-to-heading"
            className="font-display text-xl font-semibold text-[#1C241E]"
          >
            How to use Soilwise
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {HOW_TO_STEPS.map((item) => (
            <Card key={item.step} padding="md" className="space-y-2 relative overflow-hidden">
              <span className="absolute top-3 right-3 font-mono text-2xl font-bold text-[#1B4332]/10">
                {item.step}
              </span>
              <h3 className="font-semibold text-sm text-[#1C241E]">
                {item.title}
              </h3>
              <p className="text-xs text-[#48534B] leading-relaxed">
                {item.body}
              </p>
            </Card>
          ))}
        </div>
      </section>

      {/* Soil Parameters & Units Glossary */}
      <section aria-labelledby="soil-guide-heading" className="space-y-4">
        <div className="flex items-center gap-2 text-[#1B4332]">
          <BookOpen className="h-5 w-5 shrink-0" aria-hidden="true" />
          <h2
            id="soil-guide-heading"
            className="font-display text-xl font-semibold text-[#1C241E]"
          >
            Soil parameters &amp; units guide
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {SOIL_HELP_TOPICS.map((topic) => (
            <Card key={topic.title} padding="sm" className="space-y-1.5">
              <h3 className="font-semibold text-sm text-[#1C241E]">
                {topic.title}
              </h3>
              <p className="text-xs text-[#48534B] leading-relaxed">
                {topic.body}
              </p>
            </Card>
          ))}
        </div>
      </section>

      {/* Privacy & Limitations */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Card padding="md" className="space-y-2.5">
          <div className="flex items-center gap-2 text-[#1B4332]">
            <Shield className="h-4 w-4 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-lg font-semibold text-[#1C241E]">
              Data &amp; privacy
            </h2>
          </div>
          <p className="text-xs text-[#48534B] leading-relaxed">
            Soilwise collects only plot and soil information required for crop evaluation. Strict user-level isolation ensures each account can read, edit, and delete only their own verified records.
          </p>
        </Card>

        <Card padding="md" className="space-y-2.5">
          <div className="flex items-center gap-2 text-[#1B4332]">
            <Sprout className="h-4 w-4 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-lg font-semibold text-[#1C241E]">
              Limitations &amp; agronomist advice
            </h2>
          </div>
          <p className="text-xs text-[#48534B] leading-relaxed">
            Built-in crop catalogs provide planning estimates. Always consult your regional agricultural extension office or certified testing lab before applying major amendments.
          </p>
        </Card>
      </section>
    </div>
  );
}
