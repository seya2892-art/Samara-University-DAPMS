import React from 'react';
import {
  ArrowLeft,
  ClipboardCheck,
  Eye,
  HeartHandshake,
  Info,
  ShieldCheck,
  Target,
  Zap,
} from 'lucide-react';
import { SamaraCrest } from '../components/SamaraCrest.tsx';
import { useLanguage } from '../LanguageContext.tsx';
import type { TranslationKey } from '../i18n.ts';

interface AboutProps {
  onBack?: () => void;
}

interface CoreValueItem {
  key: string;
  titleKey: TranslationKey;
  descKey: TranslationKey;
  icon: typeof ShieldCheck;
  iconBg: string;
  iconColor: string;
}

const CORE_VALUES: CoreValueItem[] = [
  {
    key: 'transparency',
    titleKey: 'about.valueTransparencyTitle',
    descKey: 'about.valueTransparencyDesc',
    icon: ShieldCheck,
    iconBg: 'bg-blue-50',
    iconColor: 'text-brand-blue',
  },
  {
    key: 'accountability',
    titleKey: 'about.valueAccountabilityTitle',
    descKey: 'about.valueAccountabilityDesc',
    icon: ClipboardCheck,
    iconBg: 'bg-cyan-50',
    iconColor: 'text-brand-cyan',
  },
  {
    key: 'efficiency',
    titleKey: 'about.valueEfficiencyTitle',
    descKey: 'about.valueEfficiencyDesc',
    icon: Zap,
    iconBg: 'bg-slate-100',
    iconColor: 'text-navy-800',
  },
  {
    key: 'safety',
    titleKey: 'about.valueSafetyTitle',
    descKey: 'about.valueSafetyDesc',
    icon: HeartHandshake,
    iconBg: 'bg-emerald-50',
    iconColor: 'text-emerald-700',
  },
];

export const About: React.FC<AboutProps> = ({ onBack }) => {
  const { t } = useLanguage();

  return (
    <div className="space-y-6 pb-8">
      {/* Header Band */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="h-1 w-full bg-gradient-to-r from-navy-900 via-brand-blue to-brand-cyan" />
        <div className="px-6 py-7 sm:px-8 sm:py-8">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-5">
            <div className="flex items-start gap-4 min-w-0">
              <div className="h-14 w-14 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-center shrink-0">
                <SamaraCrest className="h-10 w-10" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-brand-blue">
                  {t('about.kicker')}
                </p>
                <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-navy-900 [text-wrap:balance]">
                  {t('about.title')}
                </h1>
                <p className="mt-1 text-sm sm:text-base font-semibold text-slate-800">
                  {t('about.university')}
                </p>
                <p className="text-xs sm:text-sm font-medium text-slate-500">
                  {t('about.systemName')}
                </p>
              </div>
            </div>

            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="self-start inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-navy-900 transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                <span>{t('about.backToDashboard')}</span>
              </button>
            )}
          </div>

          <p className="mt-5 max-w-3xl text-sm text-slate-600 leading-relaxed">
            {t('about.intro')}
          </p>
        </div>
      </section>

      {/* Section 1: About the System */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-7">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-blue-50 text-brand-blue flex items-center justify-center shrink-0">
            <Info className="h-4.5 w-4.5" />
          </div>
          <h2 className="text-lg font-bold tracking-tight text-navy-900">
            {t('about.systemTitle')}
          </h2>
        </div>
        <div className="mt-4 space-y-3 text-sm text-slate-600 leading-relaxed max-w-4xl">
          <p>{t('about.systemBody1')}</p>
          <p>{t('about.systemBody2')}</p>
        </div>
      </section>

      {/* Sections 2 & 3: Mission & Vision */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <article className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-blue-50 text-brand-blue flex items-center justify-center shrink-0">
              <Target className="h-4.5 w-4.5" />
            </div>
            <h2 className="text-lg font-bold tracking-tight text-navy-900">
              {t('about.missionTitle')}
            </h2>
          </div>
          <p className="mt-3.5 text-sm text-slate-600 leading-relaxed">
            {t('about.missionBody')}
          </p>
        </article>

        <article className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-cyan-50 text-brand-cyan flex items-center justify-center shrink-0">
              <Eye className="h-4.5 w-4.5" />
            </div>
            <h2 className="text-lg font-bold tracking-tight text-navy-900">
              {t('about.visionTitle')}
            </h2>
          </div>
          <p className="mt-3.5 text-sm text-slate-600 leading-relaxed">
            {t('about.visionBody')}
          </p>
        </article>
      </section>

      {/* Section 4: Core Values */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-navy-900">
            {t('about.valuesTitle')}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            {t('about.valuesSubtitle')}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {CORE_VALUES.map((item) => {
            const Icon = item.icon;
            return (
              <article
                key={item.key}
                className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col transition-colors duration-150 hover:border-slate-300"
              >
                <div
                  className={`h-9 w-9 rounded-lg ${item.iconBg} ${item.iconColor} flex items-center justify-center shrink-0`}
                >
                  <Icon className="h-4.5 w-4.5" />
                </div>
                <h3 className="mt-4 text-sm font-bold text-navy-900">
                  {t(item.titleKey)}
                </h3>
                <p className="mt-1.5 text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {t(item.descKey)}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      {/* Institutional Note */}
      <footer className="pt-2 border-t border-slate-200/80">
        <p className="text-xs text-slate-500 text-center">
          {t('about.officeNote')}
        </p>
      </footer>
    </div>
  );
};
