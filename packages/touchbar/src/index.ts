/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface TouchBarItem {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly once?: boolean;
}
export interface TouchBarModel {
  readonly title: string;
  readonly context?: string;
  readonly items: readonly TouchBarItem[];
}
export interface TouchBarSnapshot extends TouchBarModel {
  readonly revision: number;
}
export interface TouchBarPort {
  mount(model: TouchBarModel, action: (id: string) => void, priority?: number): () => void;
}

export function parseTouchBarModel(value: unknown): TouchBarModel {
  if (!value || typeof value !== 'object') throw new Error('Invalid Touch Bar model.');
  const input = value as Record<string, unknown>;
  const context = input.context;
  if (context !== undefined && (typeof context !== 'string' || context.length > 512))
    throw new Error('Invalid Touch Bar context.');
  if (
    typeof input.title !== 'string' ||
    input.title.length > 80 ||
    !Array.isArray(input.items) ||
    input.items.length > 8
  )
    throw new Error('Invalid Touch Bar model.');
  const ids = new Set<string>();
  const items = input.items.map((raw: unknown) => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid Touch Bar item.');
    const item = raw as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      !/^[a-z][a-z0-9-]{0,39}$/.test(item.id) ||
      ids.has(item.id) ||
      typeof item.label !== 'string' ||
      item.label.length > 48 ||
      (item.disabled !== undefined && typeof item.disabled !== 'boolean') ||
      (item.selected !== undefined && typeof item.selected !== 'boolean') ||
      (item.once !== undefined && typeof item.once !== 'boolean')
    )
      throw new Error('Invalid Touch Bar item.');
    ids.add(item.id);
    return {
      id: item.id,
      label: item.label,
      disabled: item.disabled === true,
      selected: item.selected === true,
      once: item.once === true,
    };
  });
  return { title: input.title, context, items };
}

/** Scopes share one bar. A modal supersedes navigation; stale/disabled actions never run. */
export class TouchBarController implements TouchBarPort {
  private scopes: { model: TouchBarModel; action: (id: string) => void; priority: number }[] = [];
  private state: TouchBarSnapshot = { revision: 0, title: 'Haus', items: [] };
  private listeners = new Set<() => void>();
  private consumed = new Set<string>();
  constructor(private readonly active = () => true) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  mount(model: TouchBarModel, action: (id: string) => void, priority = 0) {
    const scope = { model: parseTouchBarModel(model), action, priority };
    this.scopes.push(scope);
    this.publish();
    return () => {
      this.scopes = this.scopes.filter((item) => item !== scope);
      this.publish();
    };
  }
  private current() {
    return this.scopes.reduce<(typeof this.scopes)[number] | undefined>(
      (best, item) => (!best || item.priority >= best.priority ? item : best),
      undefined,
    );
  }
  private publish() {
    this.consumed.clear();
    this.state = {
      ...(this.current()?.model ?? { title: 'Haus', items: [] }),
      revision: this.state.revision + 1,
    };
    for (const listener of this.listeners) listener();
  }
  dispatch(id: string, revision: number) {
    const scope = this.current();
    if (
      !this.active() ||
      revision !== this.state.revision ||
      !scope?.model.items.some((item) => item.id === id && !item.disabled)
    )
      return false;
    const item = scope.model.items.find((item) => item.id === id);
    if (item?.once && this.consumed.has(id)) return false;
    if (item?.once) this.consumed.add(id);
    scope.action(id);
    return true;
  }
  close() {
    this.scopes = [];
    this.publish();
    this.listeners.clear();
  }
}

export function homeTouchBarModel(title: string, route: string): TouchBarModel {
  return {
    title,
    items: [
      { id: 'home', label: 'Home', selected: route === 'home' },
      { id: 'rooms', label: 'Rooms', selected: route === 'rooms' },
      { id: 'scenes', label: 'Scenes', selected: route === 'scenes' },
      { id: 'search', label: 'Search' },
    ],
  };
}
