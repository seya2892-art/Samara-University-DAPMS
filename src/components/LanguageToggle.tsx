import React from 'react';
import { useLanguage } from '../LanguageContext';

interface LanguageToggleProps {
  className?: string;
}

export const LanguageToggle: React.FC<LanguageToggleProps> = ({ className = '' }) => {
  const { lang, setLang, t } = useLanguage();

  return (
    <div
      role="group"
      aria-label={t('common.languageLabel')}
      className={`inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs font-semibold whitespace-nowrap shrink-0 ${className}`}
    >
      <button
        type="button"
        onClick={() => setLang('en')}
        aria-pressed={lang === 'en'}
        aria-label={t('common.switchToEnglish')}
        className={`px-2.5 py-1 rounded-md transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
          lang === 'en'
            ? 'bg-navy-900 text-white shadow-xs'
            : 'text-slate-600 hover:text-navy-900 hover:bg-white/70'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLang('am')}
        aria-pressed={lang === 'am'}
        aria-label={t('common.switchToAmharic')}
        className={`px-2.5 py-1 rounded-md transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 font-amharic focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
          lang === 'am'
            ? 'bg-navy-900 text-white shadow-xs'
            : 'text-slate-600 hover:text-navy-900 hover:bg-white/70'
        }`}
      >
        አማ
      </button>
    </div>
  );
};
