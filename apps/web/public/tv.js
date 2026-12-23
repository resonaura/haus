/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
/* The one address for every TV. It picks the newest page that this browser can open. No build
   touches this file, because it has to be read by browsers of 2011. */
(function () {
  var page = 'tv-classic';
  var css = window.CSS && window.CSS.supports;
  if (css && window.CSS.supports('display', 'flex') && window.Promise && window.WeakMap)
    page = 'tv-old';
  if (css && 'replaceAll' in String.prototype) page = 'tv';
  window.location.replace('/' + page + '/index.html');
})();
