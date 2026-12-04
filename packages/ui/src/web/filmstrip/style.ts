/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const css = `
.history-canvas-shell { position:relative;min-width:0;overflow:hidden; }
.history-canvas-shell > canvas { position:absolute;left:0;top:0;max-width:none;flex:none;pointer-events:none;contain:strict;display:block;opacity:0;animation:haus-filmstrip-arrive 220ms ease-out forwards;will-change:transform; }
.history-canvas-viewport { position:relative;width:100%;min-height:48px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;overscroll-behavior-x:contain;scroll-behavior:auto;touch-action:pan-x;overflow-anchor:none; }
.history-canvas-viewport::-webkit-scrollbar { display:none; }
.history-canvas-stage { position:relative;height:48px; }
.history-canvas-hit-target,.history-canvas-offline-label { position:absolute;top:5px;height:37px;z-index:1;transform:translateX(var(--filmstrip-subpixel,0px)); }
.history-canvas-hit-target { padding:0;border:0;border-radius:7px;background:transparent;cursor:pointer; }
.history-canvas-hit-target:focus-visible { outline:2px solid white;outline-offset:2px; }
.history-canvas-offline-label { pointer-events:none; }
@keyframes haus-filmstrip-arrive { to { opacity:1; } }
@media(prefers-reduced-motion:reduce) { .history-canvas-shell > canvas { animation:none;opacity:1; } }
`;

export function ensureFilmstripStyle() {
  if (typeof document === 'undefined' || document.getElementById('haus-camera-filmstrip-style'))
    return;
  const style = document.createElement('style');
  style.id = 'haus-camera-filmstrip-style';
  style.textContent = css;
  document.head.append(style);
}
