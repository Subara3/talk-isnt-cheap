/**
 * Translated text for messages built in the backend (Automation actions).
 * Uses the same locale files as the screens.
 */
import en from '../locales/en-US.json';
import ja from '../locales/ja-JP.json';

const FILES = { en, ja };

const lookup = (file, key) => key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), file);

/** `tr(key, values)` for 'en' or 'ja'; falls back to English, then to the key. */
export function translator(lang) {
  const file = FILES[lang] || en;
  return (key, values = {}) =>
    String(lookup(file, key) ?? lookup(en, key) ?? key).replace(/\{(\w+)\}/g, (_, k) =>
      values[k] !== undefined ? values[k] : `{${k}}`,
    );
}

export function money(amount, currency, lang) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  try {
    return new Intl.NumberFormat(lang === 'ja' ? 'ja-JP' : 'en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: currency === 'JPY' ? 0 : 2,
    }).format(amount);
  } catch (e) {
    return `${currency} ${Math.round(amount)}`;
  }
}
