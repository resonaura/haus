/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useImperativeHandle, useRef } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITheme } from '@xterm/xterm';
import type { ClientTerminalSurfaceProps } from '@haus/client/management';
import type { TerminalSearchOptions } from '@haus/core/transport';
import { resolveTerminalPalette } from '@haus/ui/components';
import { pct, px } from '@haus/ui/ir';
import { Box, useHausUi } from '@haus/ui/primitives';

function buildXtermTheme(mode: 'dark' | 'light'): ITheme {
  const palette = resolveTerminalPalette(mode);
  return {
    background: palette.background,
    foreground: palette.foreground,
    cursor: palette.cursor,
    cursorAccent: palette.cursorAccent,
    selectionBackground: palette.selectionBackground,
    black: palette.ansi16[0],
    red: palette.ansi16[1],
    green: palette.ansi16[2],
    yellow: palette.ansi16[3],
    blue: palette.ansi16[4],
    magenta: palette.ansi16[5],
    cyan: palette.ansi16[6],
    white: palette.ansi16[7],
    brightBlack: palette.ansi16[8],
    brightRed: palette.ansi16[9],
    brightGreen: palette.ansi16[10],
    brightYellow: palette.ansi16[11],
    brightBlue: palette.ansi16[12],
    brightMagenta: palette.ansi16[13],
    brightCyan: palette.ansi16[14],
    brightWhite: palette.ansi16[15],
  };
}

function readPlainBuffer(term: Terminal): string {
  const active = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < active.length; i++) {
    const line = active.getLine(i);
    if (line) lines.push(line.translateToString(true));
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

/** Browser/Electron xterm.js terminal surface implementing `ClientTerminalHandle` via `@haus/ui` `<Box />`. */
export function WebXtermTerminal({
  id,
  terminalRef,
  readOnly,
  convertEol,
  autoFocus,
  heightPx,
  onData,
  onResize,
  onOpenSearch,
  onCopyText,
}: ClientTerminalSurfaceProps) {
  const { theme } = useHausUi();
  const hostRef = useRef<HTMLElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const searchStateRef = useRef<{
    query: string;
    options: TerminalSearchOptions;
    resultIndex: number;
    resultCount: number;
  }>({
    query: '',
    options: { caseSensitive: false, wholeWord: false, regex: false },
    resultIndex: -1,
    resultCount: 0,
  });

  const callbacksRef = useRef({ onData, onResize, onOpenSearch, onCopyText });
  callbacksRef.current = { onData, onResize, onOpenSearch, onCopyText };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: !readOnly,
      disableStdin: readOnly,
      convertEol,
      fontFamily: '"SF Mono", ".SF NS Mono", Menlo, "FiraCode Nerd Font Mono", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: buildXtermTheme(theme.mode),
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    const unicode11 = new Unicode11Addon();
    const links = new WebLinksAddon((_event, uri) => {
      void window.hausElectron?.openExternal(uri).catch(() => undefined);
    });
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(unicode11);
    term.loadAddon(links);
    term.unicode.activeVersion = '11';
    term.open(host);
    fit.fit();
    if (autoFocus) term.focus();

    termRef.current = term;
    searchRef.current = search;
    callbacksRef.current.onResize({ cols: term.cols, rows: term.rows });

    const dataSub = term.onData((chunk) => callbacksRef.current.onData(chunk));
    const resizeSub = term.onResize((size) => callbacksRef.current.onResize(size));
    const resultsSub = search.onDidChangeResults((ev) => {
      searchStateRef.current.resultIndex = ev.resultIndex;
      searchStateRef.current.resultCount = ev.resultCount;
    });

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const mod = event.metaKey || event.ctrlKey;
      const lower = event.key.toLowerCase();
      if (mod && !event.shiftKey && lower === 'f') {
        event.preventDefault();
        callbacksRef.current.onOpenSearch();
        return false;
      }
      if (mod && !event.shiftKey && lower === 'c' && term.hasSelection()) {
        event.preventDefault();
        callbacksRef.current.onCopyText?.(term.getSelection());
        return false;
      }
      return true;
    });

    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // Ignore fit calls while container is detached or collapsed.
      }
    });
    observer.observe(host);

    return () => {
      observer.disconnect();
      dataSub.dispose();
      resizeSub.dispose();
      resultsSub.dispose();
      term.dispose();
      termRef.current = null;
      searchRef.current = null;
    };
  }, [autoFocus, convertEol, readOnly]);

  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.theme = buildXtermTheme(theme.mode);
  }, [theme.mode]);

  const toAddonOptions = (opts: TerminalSearchOptions): ISearchOptions => ({
    caseSensitive: opts.caseSensitive,
    wholeWord: opts.wholeWord,
    regex: opts.regex,
    decorations: {
      matchBackground: '#ff923055',
      matchBorder: '#ff9230',
      matchOverviewRuler: '#ff9230',
      activeMatchBackground: '#ff9230',
      activeMatchColorOverviewRuler: '#ff9230',
    },
  });

  useImperativeHandle(terminalRef, () => ({
    write: (data, onWritten) => termRef.current?.write(data, onWritten),
    writeln: (text) => termRef.current?.writeln(text),
    clear: () => termRef.current?.clear(),
    reset: () => termRef.current?.reset(),
    getGeometry: () => ({
      cols: termRef.current?.cols ?? 80,
      rows: termRef.current?.rows ?? 22,
    }),
    getSelection: () => termRef.current?.getSelection() ?? '',
    getPlainText: () => (termRef.current ? readPlainBuffer(termRef.current) : ''),
    search: (query, options) => {
      searchStateRef.current.query = query;
      searchStateRef.current.options = options;
      if (options.regex) {
        try {
          new RegExp(query);
        } catch {
          return { resultIndex: -1, resultCount: 0, error: 'Invalid regular expression' };
        }
      }
      searchRef.current?.findNext(query, toAddonOptions(options));
      return {
        resultIndex: searchStateRef.current.resultIndex,
        resultCount: searchStateRef.current.resultCount,
      };
    },
    findNext: () => {
      const { query, options } = searchStateRef.current;
      if (query) searchRef.current?.findNext(query, toAddonOptions(options));
      return {
        resultIndex: searchStateRef.current.resultIndex,
        resultCount: searchStateRef.current.resultCount,
      };
    },
    findPrevious: () => {
      const { query, options } = searchStateRef.current;
      if (query) searchRef.current?.findPrevious(query, toAddonOptions(options));
      return {
        resultIndex: searchStateRef.current.resultIndex,
        resultCount: searchStateRef.current.resultCount,
      };
    },
    clearSearch: () => {
      searchStateRef.current.query = '';
      searchStateRef.current.resultIndex = -1;
      searchStateRef.current.resultCount = 0;
      searchRef.current?.clearDecorations();
    },
  }));

  return (
    <Box
      id={id}
      className="haus-xterm-host"
      boxRef={(node) => {
        hostRef.current = node instanceof HTMLElement ? node : null;
      }}
      style={{ layout: { width: pct(100), height: px(heightPx) } }}
    />
  );
}
