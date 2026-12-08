/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

(() => {
  if (typeof globalThis.Intl !== 'undefined') return;

  const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const pad2 = (n) => String(n).padStart(2, '0');

  class NumberFormat {
    constructor(locales, options = {}) {
      this._locale = Array.isArray(locales) ? (locales[0] || 'en-US') : (locales || 'en-US');
      this._opts = { ...options };
    }
    resolvedOptions() {
      return {
        locale: this._locale,
        numberingSystem: 'latn',
        style: this._opts.style || 'decimal',
        currency: this._opts.currency,
        minimumIntegerDigits: this._opts.minimumIntegerDigits ?? 1,
        minimumFractionDigits: this._opts.minimumFractionDigits ?? 0,
        maximumFractionDigits: this._opts.maximumFractionDigits ?? 3,
        useGrouping: this._opts.useGrouping ?? true,
      };
    }
    format(value) {
      let num = Number(value);
      if (!Number.isFinite(num)) return String(num);
      const style = this._opts.style || 'decimal';
      if (style === 'percent') num *= 100;
      const minF = this._opts.minimumFractionDigits ?? (style === 'currency' ? 2 : 0);
      const maxF = this._opts.maximumFractionDigits ?? Math.max(minF, style === 'percent' ? 0 : 3);
      let fixed = num.toFixed(Math.min(20, Math.max(0, maxF)));
      if (maxF > minF && fixed.includes('.')) {
        let [intPart, fracPart] = fixed.split('.');
        while (fracPart.length > minF && fracPart.endsWith('0')) fracPart = fracPart.slice(0, -1);
        fixed = fracPart.length ? `${intPart}.${fracPart}` : intPart;
      }
      if (this._opts.useGrouping !== false) {
        const [i, f] = fixed.split('.');
        const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        fixed = f !== undefined ? `${grouped}.${f}` : grouped;
      }
      if (style === 'percent') return `${fixed}%`;
      if (style === 'currency') return `${this._opts.currency === 'EUR' ? '€' : '$'}${fixed}`;
      return fixed;
    }
    formatToParts(value) {
      const s = this.format(value);
      return [{ type: 'integer', value: s }];
    }
    static supportedLocalesOf(l) { return Array.isArray(l) ? [...l] : [l]; }
  }

  class DateTimeFormat {
    constructor(locales, options = {}) {
      this._locale = Array.isArray(locales) ? (locales[0] || 'en-US') : (locales || 'en-US');
      this._opts = { ...options };
    }
    resolvedOptions() {
      return {
        locale: this._locale,
        calendar: 'gregory',
        numberingSystem: 'latn',
        timeZone: this._opts.timeZone || 'UTC',
        hour12: this._opts.hour12 ?? false,
        ...this._opts,
      };
    }
    formatToParts(dateInput) {
      const d = dateInput instanceof Date ? dateInput : new Date(dateInput ?? Date.now());
      const yr = String(d.getFullYear());
      const mo = d.getMonth();
      const day = d.getDate();
      const wd = d.getDay();
      const hr = d.getHours();
      const mn = d.getMinutes();
      const sc = d.getSeconds();
      const o = this._opts;
      const parts = [];
      if (o.weekday) {
        parts.push({ type: 'weekday', value: o.weekday === 'long' ? DAYS_LONG[wd] : DAYS_SHORT[wd] });
      }
      const hasDate = o.year || o.month || o.day || o.dateStyle || (!o.hour && !o.minute && !o.second && !o.timeStyle);
      const hasTime = o.hour || o.minute || o.second || o.timeStyle;
      if (hasDate) {
        if (parts.length) parts.push({ type: 'literal', value: ', ' });
        if (o.month === 'long') {
          parts.push({ type: 'month', value: MONTHS_LONG[mo] }, { type: 'literal', value: ' ' }, { type: 'day', value: String(day) });
          if (o.year) parts.push({ type: 'literal', value: ', ' }, { type: 'year', value: yr });
        } else if (o.month === 'short') {
          parts.push({ type: 'month', value: MONTHS_SHORT[mo] }, { type: 'literal', value: ' ' }, { type: 'day', value: String(day) });
          if (o.year) parts.push({ type: 'literal', value: ', ' }, { type: 'year', value: yr });
        } else {
          parts.push(
            { type: 'month', value: pad2(mo + 1) },
            { type: 'literal', value: '/' },
            { type: 'day', value: pad2(day) },
            { type: 'literal', value: '/' },
            { type: 'year', value: yr },
          );
        }
      }
      if (hasTime) {
        if (parts.length) parts.push({ type: 'literal', value: ', ' });
        const h12 = o.hour12 ?? false;
        const dispH = h12 ? ((hr % 12) || 12) : hr;
        parts.push(
          { type: 'hour', value: pad2(dispH) },
          { type: 'literal', value: ':' },
          { type: 'minute', value: pad2(mn) },
        );
        if (o.second || o.timeStyle === 'medium' || o.timeStyle === 'long') {
          parts.push({ type: 'literal', value: ':' }, { type: 'second', value: pad2(sc) });
        }
        if (h12) parts.push({ type: 'literal', value: ' ' }, { type: 'dayPeriod', value: hr >= 12 ? 'PM' : 'AM' });
      }
      return parts;
    }
    format(dateInput) {
      return this.formatToParts(dateInput).map((p) => p.value).join('');
    }
    static supportedLocalesOf(l) { return Array.isArray(l) ? [...l] : [l]; }
  }

  class Collator {
    constructor(locales, options = {}) {
      this._locale = Array.isArray(locales) ? (locales[0] || 'en-US') : (locales || 'en-US');
      this._opts = { ...options };
      this.compare = (a, b) => {
        const sa = String(a), sb = String(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      };
    }
    resolvedOptions() { return { locale: this._locale, ...this._opts }; }
    static supportedLocalesOf(l) { return Array.isArray(l) ? [...l] : [l]; }
  }

  class PluralRules {
    constructor(locales, options = {}) { this._locale = locales || 'en-US'; this._opts = options; }
    select(n) { return Number(n) === 1 ? 'one' : 'other'; }
    resolvedOptions() { return { locale: this._locale, type: this._opts.type || 'cardinal' }; }
    static supportedLocalesOf(l) { return Array.isArray(l) ? [...l] : [l]; }
  }

  class RelativeTimeFormat {
    constructor(locales, options = {}) { this._locale = locales || 'en-US'; this._opts = options; }
    format(val, unit) {
      const n = Math.round(Number(val));
      const u = String(unit).replace(/s$/, '');
      const plural = Math.abs(n) === 1 ? u : `${u}s`;
      return n < 0 ? `${Math.abs(n)} ${plural} ago` : `in ${n} ${plural}`;
    }
    formatToParts(val, unit) { return [{ type: 'literal', value: this.format(val, unit) }]; }
    resolvedOptions() { return { locale: this._locale, ...this._opts }; }
    static supportedLocalesOf(l) { return Array.isArray(l) ? [...l] : [l]; }
  }

  class ListFormat {
    constructor(locales, options = {}) { this._locale = locales || 'en-US'; this._opts = options; }
    format(list) {
      const arr = Array.from(list || [], String);
      if (arr.length <= 1) return arr[0] || '';
      if (arr.length === 2) return `${arr[0]} and ${arr[1]}`;
      return `${arr.slice(0, -1).join(', ')}, and ${arr[arr.length - 1]}`;
    }
    resolvedOptions() { return { locale: this._locale, ...this._opts }; }
    static supportedLocalesOf(l) { return Array.isArray(l) ? [...l] : [l]; }
  }

  class Segmenter {
    constructor(locales, options = {}) { this._locale = locales || 'en-US'; this._gran = options.granularity || 'grapheme'; }
    segment(input) {
      const s = String(input);
      const items = [];
      let idx = 0;
      for (const ch of s) {
        items.push({ segment: ch, index: idx, input: s, isWordLike: /\w/.test(ch) });
        idx += ch.length;
      }
      return { [Symbol.iterator]: () => items[Symbol.iterator]() };
    }
    resolvedOptions() { return { locale: this._locale, granularity: this._gran }; }
    static supportedLocalesOf(l) { return Array.isArray(l) ? [...l] : [l]; }
  }

  globalThis.Intl = {
    NumberFormat,
    DateTimeFormat,
    Collator,
    PluralRules,
    RelativeTimeFormat,
    ListFormat,
    Segmenter,
    getCanonicalLocales: (l) => (Array.isArray(l) ? l.map(String) : l ? [String(l)] : []),
  };
})();
