/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * WebKit had no `Intl` before Safari 10, so the TVs of 2014 to 2016 with it have none. This is what
 * the app uses of it, in English as its words are, and with the clock of 24 hours.
 */
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const two = (part: number): string => `0${part}`.slice(-2);

export class OldDateTimeFormat {
  constructor(
    _locale?: string,
    private readonly options: Intl.DateTimeFormatOptions = {},
  ) {}

  format = (when: Date | number = new Date()): string => {
    const date = new Date(when);
    const { weekday, month, day, year, hour, minute, second } = this.options;
    const isPlain = !weekday && !month && !day && !year && !hour && !minute && !second;
    const name = DAYS[date.getDay()] ?? '';
    const parts = [
      weekday && (weekday === 'long' ? name : name.slice(0, 3)),
      [(month || isPlain) && MONTHS[date.getMonth()], (day || isPlain) && date.getDate()]
        .filter(Boolean)
        .join(' '),
      (year || isPlain) && date.getFullYear(),
      [hour && date.getHours(), minute && date.getMinutes(), second && date.getSeconds()]
        .filter((part): part is number => typeof part === 'number')
        .map(two)
        .join(':'),
    ];
    return parts.filter(Boolean).join(', ');
  };

  /** Only the distance to Greenwich is known. The signs of these names are the other way round. */
  resolvedOptions(): { locale: string; timeZone: string } {
    const west = Math.round(new Date().getTimezoneOffset() / 60);
    return { locale: 'en', timeZone: west ? `Etc/GMT${west > 0 ? '+' : ''}${west}` : 'UTC' };
  }
}

export class OldNumberFormat {
  constructor(
    _locale?: string,
    private readonly options: Intl.NumberFormatOptions = {},
  ) {}

  format = (value: number): string => {
    const text = String(Number(value.toFixed(this.options.maximumFractionDigits ?? 3)));
    if (this.options.useGrouping === false) return text;
    const [whole = '', part] = text.split('.');
    return whole.replace(/\B(?=(\d{3})+$)/g, ',') + (part ? `.${part}` : '');
  };
}

export class OldCollator {
  constructor(
    _locale?: string,
    private readonly options: Intl.CollatorOptions = {},
  ) {}

  compare = (first: string, second: string): number => {
    const [one, other] = [first, second].map(
      (text) =>
        text
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .match(/\d+|\D+/g) ?? [],
    );
    for (let index = 0; one && other && index < Math.max(one.length, other.length); index++) {
      const [left = '', right = ''] = [one[index], other[index]];
      const away = this.options.numeric ? Number(left) - Number(right) : NaN;
      if (left && right && away) return away < 0 ? -1 : 1;
      if (left !== right && (!left || !right || Number.isNaN(away))) return left < right ? -1 : 1;
    }
    return 0;
  };
}

/** Each of these can also be called without `new`. */
const either = <Made>(make: new (locale?: string, options?: object) => Made) =>
  function (locale?: string, options?: object): Made {
    return new make(locale, options);
  };

if (!('Intl' in globalThis))
  Object.assign(globalThis, {
    Intl: {
      DateTimeFormat: either(OldDateTimeFormat),
      NumberFormat: either(OldNumberFormat),
      Collator: either(OldCollator),
    },
  });
