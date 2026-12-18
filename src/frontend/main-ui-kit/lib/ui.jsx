/**
 * ui.js — small helpers shared by both screens.
 */
import React, { useEffect, useState } from 'react';
import { I18nProvider, Button } from '@forge/react';
import { invoke, view } from '@forge/bridge';

/**
 * Fill {placeholders} in a translated string.
 * Forge's `t` function returns plain strings, so interpolation is done here.
 */
export function fmt(text, values = {}) {
  return String(text).replace(/\{(\w+)\}/g, (_, k) => (values[k] !== undefined ? values[k] : `{${k}}`));
}

/** Format a whole amount of money for the current language. */
export function formatMoney(amount, currency, locale) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  try {
    return new Intl.NumberFormat(locale || 'en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: currency === 'JPY' ? 0 : 2,
    }).format(amount);
  } catch (e) {
    return `${currency} ${Math.round(amount)}`;
  }
}

/** missingFields() returns 'ai.training'; the locale files use 'aiTraining'. */
export const missingKey = (field) =>
  field.startsWith('ai.') ? `ai${field[3].toUpperCase()}${field.slice(4)}` : field;

/** Read the value out of a UI Kit onChange argument (event, option, or raw value). */
export const valueOf = (e) => (e && e.target ? e.target.value : e);

/**
 * Wraps a screen with the i18n provider and lets the user switch between
 * English and Japanese. The choice is saved per user by the resolver; when
 * nothing is saved, Forge uses the user's Atlassian language setting.
 *
 * The child receives `languageButton` to place wherever it fits.
 */
export function LocaleRoot({ children }) {
  const [locale, setLocale] = useState(undefined);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const saved = await invoke('getLocale');
        if (saved) {
          setLocale(saved);
        } else {
          // No saved choice: follow the user's Atlassian language.
          // The context gives e.g. "ja_JP"; Forge locale codes look like "ja-JP".
          const ctx = await view.getContext();
          const raw = String(ctx?.locale || '').replace('_', '-');
          setLocale(raw.toLowerCase().startsWith('ja') ? 'ja-JP' : 'en-US');
        }
      } catch (e) {
        setLocale('en-US');
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  if (!loaded) return null;

  // `effective` is only used to choose the label of the toggle button.
  const toggle = async (current) => {
    const next = current === 'ja-JP' ? 'en-US' : 'ja-JP';
    setLocale(next);
    await invoke('setLocale', { locale: next });
  };

  return (
    <I18nProvider locale={locale}>
      {children({
        languageButton: (currentLocale, label) => (
          <Button appearance="subtle" spacing="compact" onClick={() => toggle(currentLocale)}>
            {label}
          </Button>
        ),
      })}
    </I18nProvider>
  );
}
