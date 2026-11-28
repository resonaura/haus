/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { TouchBarModel, TouchBarPort } from './index.js';

const Context = createContext<TouchBarPort | undefined>(undefined);
export function TouchBarProvider({
  port,
  children,
}: {
  readonly port?: TouchBarPort;
  readonly children: ReactNode;
}) {
  return <Context.Provider value={port}>{children}</Context.Provider>;
}
export function useTouchBar(model: TouchBarModel, action: (id: string) => void, priority = 0) {
  const port = useContext(Context),
    handler = useRef(action);
  const current = useRef(model);
  const encoded = JSON.stringify({
    ...model,
    title: model.title.slice(0, 80),
    items: model.items.map((item) => ({ ...item, label: item.label.slice(0, 48) })),
  });
  useLayoutEffect(() => {
    handler.current = action;
    current.current = model;
  });
  useLayoutEffect(() => {
    if (!port) return;
    const snapshot = JSON.parse(encoded) as TouchBarModel;
    return port.mount(
      snapshot,
      (id) => {
        if (
          current.current.context === snapshot.context &&
          current.current.items.some((item) => item.id === id && !item.disabled)
        )
          handler.current(id);
      },
      priority,
    );
  }, [port, encoded, priority]);
}
