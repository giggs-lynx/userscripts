// ==UserScript==
// @name         holodori.best Puka Puka Fight：取消 30 秒計算
// @namespace    https://github.com/giggs-lynx/userscripts
// @version      1.0.0
// @description  自訂局面也用一般局面的 2 秒計算，不再等 30 秒
// @match        https://holodori.best/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==

// How the site does it (index-*.js): pressing Calculate sends the Fairy Stockfish
// worker "go movetime 2000" for a solo stage, or "go movetime 30000" for a custom
// position, and hides the intermediate lines until the engine answers "bestmove".
// This rewrites the 30000 to the normal-stage value before it reaches the worker.
(function () {
  'use strict';

  const SLOW = /^go movetime 30000$/;
  const NORMAL_MS = 2000;

  const original = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (typeof message === 'string' && SLOW.test(message)) {
      message = `go movetime ${NORMAL_MS}`;
    }
    return original.call(this, message, ...rest);
  };
})();
