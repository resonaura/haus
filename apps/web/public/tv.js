/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
/* The one address for every TV. No build touches this file, so it has to be ES5 as it is. It asks
   for what the page needs and not for the year of the TV. */
(function () {
  var css = window.CSS && window.CSS.supports;
  var isNew = css && 'replaceAll' in String.prototype;
  window.location.replace(isNew ? '/tv/index.html' : '/tv-old/index.html');
})();
