/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
/* Runs inside PhantomJS, which reads only scripts of its own time. It does what `phantom.ts` asks
   over a local port: open a page, read an expression, press a key and take a picture. */
var system = require('system');
var page = require('webpage').create();
var complaints = [];

page.viewportSize = { width: Number(system.args[2]), height: Number(system.args[3]) };
page.settings.userAgent = system.args[4];
page.onError = function (message, trace) {
  complaints.push(message + ' ' + (JSON.stringify(trace) || '').slice(0, 600));
};

page.onConsoleMessage = function (message) {
  if (/error|warn/i.test(message)) complaints.push('console: ' + message.slice(0, 600));
};
page.onResourceError = function (error) {
  complaints.push('load: ' + error.url + ' ' + error.errorString);
};

page.onInitialized = function () {
  if (system.args[5]) page.evaluateJavaScript('function () { ' + system.args[5] + ' }');
};

function act(ask) {
  if (ask.act === 'open') page.open(ask.url);
  else if (ask.act === 'read')
    return page.evaluateJavaScript('function () { return JSON.stringify(' + ask.text + '); }');
  else if (ask.act === 'key') page.sendEvent(ask.type, ask.code);
  else if (ask.act === 'click') page.sendEvent('click', ask.x, ask.y);
  else if (ask.act === 'picture') return page.renderBase64('PNG');
  else if (ask.act === 'complaints') return JSON.stringify(complaints);
  else if (ask.act === 'close') setTimeout(phantom.exit, 50);
  return '';
}

var server = require('webserver').create();
var open = server.listen('127.0.0.1:' + system.args[1], function (request, response) {
  var body = '';
  response.statusCode = 200;
  try {
    body = String(act(JSON.parse(request.post)));
  } catch (error) {
    response.statusCode = 500;
    body = String(error);
  }
  response.write(body);
  response.close();
});
if (!open) phantom.exit(1);
