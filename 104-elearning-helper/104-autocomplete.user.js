// ==UserScript==
// @name         104 企業學習平台 - 課程助手（單元解鎖 + 測驗自動解題）
// @namespace    https://github.com/giggs-lynx
// @version      3.0.0
// @description  課程頁批次完課影片/教材；測驗全自動解題（進測驗→學正解→填答→送出，免疫洗題序）。指令收進 x104.* 命名空間，打 x104.help() 看說明。
// @author       giggs-lynx
// @homepageURL  https://github.com/giggs-lynx/userscripts/tree/main/104-elearning-helper
// @supportURL   https://github.com/giggs-lynx/userscripts/issues
// @downloadURL  https://raw.githubusercontent.com/giggs-lynx/userscripts/main/104-elearning-helper/104-autocomplete.user.js
// @updateURL    https://raw.githubusercontent.com/giggs-lynx/userscripts/main/104-elearning-helper/104-autocomplete.user.js
// @match        https://training.104.com.tw/elearning/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // ---------- 除錯開關（預設關閉；x104.debug() 切換，存 localStorage → 重載後仍有效） ----------
  const DEBUG_KEY = 'x104_debug';
  let DEBUG = localStorage.getItem(DEBUG_KEY) === '1';
  const dbg = (...a) => { if (DEBUG) console.log('[x104]', ...a); };

  dbg('腳本載入 v3.0.0 @', location.href);

  const API_DETAIL = '/api/elearning/productChapterDetail';
  const API_PROGRESS = '/api/elearning/updateVideoProgress';
  const DELAY_MS = 600; // 每筆間隔，避免太密

  const post = (url, body) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    }).then((r) => r.json());

  // 從網址抓 product_key，例如 /elearning/course/p-104-XXXXXX
  function getProductKey() {
    const m = location.pathname.match(/(p-\d+-\d+)/);
    return m ? m[1] : null;
  }

  // 掃出第一個 course_id
  function findCourseId(o) {
    let found = null;
    (function walk(x) {
      if (!x || typeof x !== 'object' || found) return;
      if (x.course_id) { found = x.course_id; return; }
      (Array.isArray(x) ? x : Object.values(x)).forEach(walk);
    })(o);
    return found;
  }

  // 依 chapter[].content[] 順序列出所有單元，分類影片/測驗，並判斷完課狀態與鎖定
  function collectUnits(data) {
    const quizMeta = {};
    (data.quiz || []).forEach((q) => { if (q.quiz_id != null) quizMeta[q.quiz_id] = q; });
    const units = [];
    (data.chapter || []).forEach((ch) => {
      (ch.content || []).forEach((u) => {
        const isVideo = u.id_name === 'video_id' || u.id_name === 'material_id';
        const isQuiz = u.id_name === 'quiz_id';
        if (!isVideo && !isQuiz) return;
        let done;
        if (isQuiz) {
          const m = quizMeta[u.id_value] || {};
          const pass = m.pass_score || 0;
          const hi = u.highest_score || m.highest_score || 0;
          // ✅ 只在「達及格分」時亮起；單純作答過（finish_status===1）但沒及格不算完成。
          // 若平台沒給及格分（pass<=0，無及格門檻），才退而用 finish_status 視為完成。
          done = pass > 0 ? hi >= pass : u.finish_status === 1;
        } else {
          done = u.is_finish === 1 || u.finish_status === 1;
        }
        units.push({
          kind: isQuiz ? 'quiz' : 'video',
          id_name: u.id_name,
          id_value: u.id_value,
          title: u.name || u.title || String(u.id_value),
          time: u.video_length || u.current_play_time || 99999,
          is_finish: done,
          // 平台回傳的鎖定狀態：need_finish=1 的課，未完課的前置單元/測驗會是 1；
          // need_finish=0 的課不回傳此欄位（→ undefined → 視為未鎖）。會隨完課進度更新。
          isLock: !!u.isLock,
        });
      });
    });
    return units;
  }

  async function loadDetail() {
    const pk = getProductKey();
    if (!pk) throw new Error('網址裡找不到 product_key（p-xxx-xxx），請在課程頁執行。');
    const res = await post(API_DETAIL, { product_key: pk });
    const data = res.data || res;
    // need_finish=1：平台要求依序完課（看完所有影片）才能測驗；=0：測驗未鎖，可直接考。
    const needFinish = data.need_finish === 1 || data.need_finish === true;
    return { pk, data, needFinish, courseId: findCourseId(data), units: collectUnits(data) };
  }

  // ---------- 題庫（localStorage） ----------
  const DB_KEY = 'x104_answer_db';
  const loadDB = () => { try { return JSON.parse(localStorage.getItem(DB_KEY) || '{}'); } catch (e) { return {}; } };
  const saveDB = (db) => localStorage.setItem(DB_KEY, JSON.stringify(db));

  // 自動駕駛狀態（完課影片→reload→reload 後自動接手進測驗）。用 sessionStorage：跨 reload 保留、關分頁自動清。
  const PILOT_KEY = 'x104_pilot';
  const loadPilot = () => { try { return JSON.parse(sessionStorage.getItem(PILOT_KEY) || 'null'); } catch (e) { return null; } };
  const setPilot = (p) => sessionStorage.setItem(PILOT_KEY, JSON.stringify(p));
  const clearPilot = () => sessionStorage.removeItem(PILOT_KEY);

  // 正規化：題幹去空白＋去題號（DOM 有「01.」、API 沒有）；選項去掉「A.」前綴與空白 → 用內容比對，免疫洗序
  const normTitle = (s) => (s || '').replace(/\s+/g, '').replace(/^\d{1,3}[.、．)）]?/, '');
  const normOpt = (s) => (s || '').replace(/^\s*[A-Za-z]\s*[.、\)．）]?\s*/, '').replace(/\s+/g, '');
  // 選項集合指紋：normOpt 後排序串接（與順序無關 → 免疫 shuffle）。
  const optsFp = (texts) => (texts || []).map(normOpt).sort().join('#');
  // 題庫主鍵：題幹（去題號/空白）+ 選項指紋。避免「兩題題幹相同、選項不同」時互相覆蓋。
  const dbKey = (title, optTexts) => normTitle(title) + '||' + optsFp(optTexts);

  // ---------- 攔截 XMLHttpRequest（axios 底層），捕捉 createQuiz 請求 + submitQuiz 結果 ----------
  let lastCreateQuiz = null; // {url, body}
  let createQuizSeq = 0;     // 每觸發一次 createQuiz +1，用來偵測「新考卷已載入」
  let submitWaiters = [];    // UI 流程等待「送出完成」用
  let progressRenderTimer = null; // 偵測到平台原生完課後，debounce 刷新面板
  const nextSubmit = () => new Promise((res) => submitWaiters.push(res));
  (function hookXHR() {
    const O = XMLHttpRequest.prototype.open, S = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__u = u; this.__m = m; return O.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      this.__b = body;
      this.addEventListener('load', function () {
        try {
          const u = this.__u || '';
          if (u.includes('/api/elearning/createQuiz')) {
            lastCreateQuiz = { url: u, body: this.__b };
            createQuizSeq++;
          } else if (u.includes('/api/elearning/submitQuiz')) {
            const j = JSON.parse(this.responseText);
            const rid = j && j.data && j.data.result_id;
            if (rid) { window.__x104lastRid = rid; harvest(rid); } // 被動學答案
            const ws = submitWaiters; submitWaiters = [];
            ws.forEach((fn) => fn(rid || null)); // 喚醒 UI 流程
          } else if (u.includes('/api/elearning/updateVideoProgress')) {
            // 平台原生看完影片會打這支；只在「真的完課」(is_finish) 時刷新面板，
            // 避免播放中持續存進度的 tick 一直重繪。
            let fin = false;
            try { const b = JSON.parse(this.__b); fin = b && (b.is_finish === true || b.is_finish === 1); } catch (e) {}
            dbg('updateVideoProgress is_finish=', fin, ' body=', this.__b);
            if (fin) {
              clearTimeout(progressRenderTimer);
              progressRenderTimer = setTimeout(() => { dbg('偵測到平台完課 → 刷新面板'); safeRender(); }, DELAY_MS);
            }
          }
        } catch (e) {}
      });
      return S.apply(this, arguments);
    };
  })();

  // ---------- DOM 工具：找按鈕、可見性 ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }
  // 依文字找按鈕（含 role=button 的 div、以及 104 自訂的 div.btn）
  const BTN_SEL = 'button, [role="button"], a.chakra-button, .btn';
  function findBtn(re) {
    const els = document.querySelectorAll(BTN_SEL);
    let hit = null;
    for (const el of els) {
      if (el.disabled) continue;
      const t = (el.textContent || '').trim();
      if (re.test(t) && visible(el)) {
        // 優先選「文字最短」的，避免抓到包住按鈕的外層大容器
        if (!hit || t.length < hit.textContent.trim().length) hit = el;
      }
    }
    return hit;
  }

  // 從 quizResult 撈正解存進 DB（isCheck = 正解 key；複選會有多個）
  async function harvest(resultId) {
    const r = await fetch('/api/elearning/quizResult/detail/' + resultId, { credentials: 'include' }).then((x) => x.json());
    const qs = (r.data && r.data.answer_content) || [];
    const db = loadDB();
    let n = 0;
    qs.forEach((q, i) => {
      const opts = q.content || [];
      // ⚠️ 結果回傳裡：isCheck = 正解(key)，answer = 我們送出的答案（與 submit body 的 answer=選擇 對應）
      const correctRaw = opts.filter((o) => o.isCheck).map((o) => o.name);
      const submitRaw = opts.filter((o) => o.answer).map((o) => o.name);
      const correct = correctRaw.map(normOpt);
      if (correct.length) { db[dbKey(q.title, opts.map((o) => o.name))] = correct; n++; }
      dbg(`[harvest] Q${i + 1} 對錯:${q.result ? '✓' : '✗'} | 正解(isCheck):${JSON.stringify(correctRaw)} | 我送出(answer):${JSON.stringify(submitRaw)}`);
    });
    saveDB(db);
    return n;
  }

  // ---------- 純 API 解題引擎（後備：createQuiz → submitQuiz → quizResult 撈正解，不走畫面） ----------
  // 在 createQuiz 回傳資料裡找出題目陣列（含 title + content[options]）
  function findQuestions(data) {
    let best = null;
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o) && o.length && o.every((x) => x && x.title && Array.isArray(x.content))) {
        if (!best || o.length > best.length) best = o;
      }
      (Array.isArray(o) ? o : Object.values(o)).forEach(walk);
    })(data);
    return best;
  }
  function findTempId(data) {
    let t = null;
    (function walk(o) { if (!o || typeof o !== 'object' || t) return; if (o.temp_id != null) { t = o.temp_id; return; } (Array.isArray(o) ? o : Object.values(o)).forEach(walk); })(data);
    return t;
  }
  // 取得一份全新的測驗（replay createQuiz）→ {questions, temp_id, raw}
  async function freshQuiz() {
    if (!lastCreateQuiz) throw new Error('尚未攔截到 createQuiz；請先進入測驗或按一次「重新測驗」讓它載入。');
    const res = await fetch(lastCreateQuiz.url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: lastCreateQuiz.body,
    }).then((x) => x.json());
    const data = res.data || res;
    return { questions: findQuestions(data), temp_id: findTempId(data), raw: data };
  }
  // 用 DB 把題目標上正解，組出 submitQuiz body
  function buildSubmit(quiz, mode) {
    const db = loadDB();
    let unknown = 0;
    quiz.questions.forEach((q) => {
      const key = db[dbKey(q.title, q.content.map((o) => o.name))];
      q.content.forEach((opt, i) => {
        let pick = false;
        if (mode === 'correct') {
          if (!key) { unknown++; }
          else pick = key.includes(normOpt(opt.name));
        } else if (mode === 'first') {
          pick = i === 0; // 隨便答：每題勾第一個
        }
        if (pick) opt.answer = true; else delete opt.answer;
      });
    });
    return { body: { content: quiz.questions, temp_id: quiz.temp_id }, unknown };
  }
  const submitQuiz = (body) =>
    fetch('/api/elearning/submitQuiz', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((x) => x.json());

  // 純 API 全自動：（必要時先學答案）→ 提交正解 → 回報分數
  async function autoSolveApi(onLog) {
    const say = onLog || ((m) => console.log(m));
    say('取得測驗…');
    let quiz = await freshQuiz();
    if (!quiz.questions) throw new Error('createQuiz 回傳找不到題目結構，請把回應貼給作者。');
    say(`本次 ${quiz.questions.length} 題。`);

    let built = buildSubmit(quiz, 'correct');
    if (built.unknown > 0) {
      say('尚未學過此題庫 → 先丟一次測試卷學答案…');
      const tmp = buildSubmit(quiz, 'first');
      const tmpRes = await submitQuiz(tmp.body);
      const rid = tmpRes && tmpRes.data && tmpRes.data.result_id;
      if (!rid) throw new Error('測試提交失敗：' + JSON.stringify(tmpRes));
      const learned = await harvest(rid);
      say(`已學到 ${learned} 題答案。重新取卷…`);
      quiz = await freshQuiz();
      built = buildSubmit(quiz, 'correct');
      if (built.unknown > 0) throw new Error('仍有題目無正解，可能題庫不一致。');
    }

    say('提交正解…');
    const res = await submitQuiz(built.body);
    const rid = res && res.data && res.data.result_id;
    if (!rid) throw new Error('提交失敗：' + JSON.stringify(res));

    const detail = await fetch('/api/elearning/quizResult/detail/' + rid, { credentials: 'include' }).then((x) => x.json());
    const ac = (detail.data && detail.data.answer_content) || [];
    const right = ac.filter((q) => q.result).length;
    say(`✅ 完成！得分 ${right * 10} (${right}/${ac.length})。重新整理頁面查看。`);
    return { resultId: rid, score: right * 10 };
  }

  // ---------- 測驗：抓題目 / 填答 ----------
  // 回傳 [{n, type, title, options:[{letter,text}]}]
  function readExam() {
    const qs = document.querySelectorAll('.question-group .question, .ExamPage .question');
    const out = [];
    qs.forEach((q, idx) => {
      const titleEl = q.querySelector('.title');
      if (!titleEl) return;
      const title = titleEl.textContent.trim();
      const checks = q.querySelectorAll('input.chakra-checkbox__input, input[type="checkbox"]');
      const radios = q.querySelectorAll('input.chakra-radio__input, input[type="radio"]');
      const isMulti = checks.length > 0;
      const inputs = isMulti ? checks : radios;
      const labels = q.querySelectorAll('.chakra-checkbox__label, .chakra-radio__label');
      const options = [];
      inputs.forEach((inp, j) => {
        const letter = String.fromCharCode(65 + j);
        const text = (labels[j] ? labels[j].textContent : '').trim();
        options.push({ letter, text });
      });
      out.push({ n: idx + 1, type: isMulti ? '複選' : '單選', title, options });
    });
    return out;
  }

  function examToText(exam) {
    return exam
      .map((q) => {
        const opts = q.options.map((o) => `   ${o.text}`).join('\n');
        return `${q.title}  (${q.type})\n${opts}`;
      })
      .join('\n\n');
  }

  // answers 對齊題目順序，每題可為 "AC" / "A,C" / ["A","C"] / [0,2]
  function normalizeAns(a) {
    if (Array.isArray(a)) {
      return a.map((x) => (typeof x === 'number' ? x : x.toString().trim().toUpperCase().charCodeAt(0) - 65));
    }
    return a.toString().toUpperCase().replace(/[^A-Z]/g, '').split('').map((c) => c.charCodeAt(0) - 65);
  }

  function fillExam(answers) {
    if (!Array.isArray(answers)) { console.error('answers 要是陣列，順序對齊題目。例：["AC","C","A",...]'); return; }
    const qs = document.querySelectorAll('.question-group .question, .ExamPage .question');
    let done = 0;
    qs.forEach((q, i) => {
      if (answers[i] == null) return;
      const want = new Set(normalizeAns(answers[i]));
      const checks = q.querySelectorAll('input.chakra-checkbox__input, input[type="checkbox"]');
      const radios = q.querySelectorAll('input.chakra-radio__input, input[type="radio"]');
      const inputs = checks.length ? checks : radios;
      inputs.forEach((inp, j) => {
        const shouldCheck = want.has(j);
        if (inp.checked !== shouldCheck) inp.click(); // 透過 click 觸發 React onChange，直接改 checked 不會生效
      });
      done++;
    });
    dbg(`fillExam 完成：填了 ${done} 題。`);
    return done;
  }

  // 把 DB 的正解對應到「畫面上這份考卷」→ answers 陣列（對齊題目順序）+ 缺漏題數
  function answersFromDB(exam) {
    const db = loadDB();
    let unknown = 0;
    const answers = exam.map((q) => {
      const key = db[dbKey(q.title, q.options.map((o) => o.text))];
      if (!key) { unknown++; return null; }
      const letters = q.options.filter((o) => key.includes(normOpt(o.text))).map((o) => o.letter);
      if (!letters.length) { unknown++; return null; } // 命中題庫但選項全對不上
      return letters.join('');
    });
    return { answers, unknown };
  }

  // ---------- 進測驗 / 送出 ----------
  // 按下「送出」，處理可能跳出的確認視窗，回傳 result_id
  async function clickSubmit(say) {
    const btn = findBtn(/送出|提交|交卷|完成測驗/);
    if (!btn) throw new Error('找不到「送出」按鈕，請執行 x104.buttons() 把清單貼給作者。');
    const done = nextSubmit();
    btn.click();
    const settled = await Promise.race([
      done.then((rid) => ({ rid })),
      sleep(1800).then(() => ({ timeout: true })),
    ]);
    if (settled.timeout) {
      const ok = findBtn(/^確定$|^確認$|^是$|確定送出|確認送出/);
      if (ok) { say && say('偵測到確認視窗，點擊確認…'); ok.click(); }
      return await done; // 等真正送出完成
    }
    return settled.rid;
  }

  // 依標題點擊「課程大綱裡的測驗單元」。平台結構：<li> > .lessonsTitle（可點的是外層 li）
  let panelEl = null; // 指向自己的面板，比對時要排除
  function clickByText(text, say) {
    const target = normTitle(text || ''); // 與題庫一致的正規化
    if (!target) return null;
    // 1) 平台大綱：.lessonsTitle → 點 closest('li')
    const titles = Array.prototype.slice
      .call(document.querySelectorAll('.lessonsTitle'))
      .filter((el) => visible(el) && !(panelEl && panelEl.contains(el)));
    let hit = null, hitDiff = Infinity;
    for (const el of titles) {
      const t = normTitle(el.textContent || '');
      if (!t) continue;
      if (t === target || t.includes(target) || target.includes(t)) {
        const diff = Math.abs(t.length - target.length);
        if (diff < hitDiff) { hit = el; hitDiff = diff; }
      }
    }
    if (hit) {
      const li = hit.closest('li') || hit;
      say && say('點擊單元：「' + (hit.textContent || '').trim().slice(0, 30) + '」');
      li.click();
      return li;
    }
    if (titles.length) say && say('⚠️ 大綱單元對不上，現有：' + titles.map((e) => '「' + e.textContent.trim().slice(0, 16) + '」').join(' '));
    // 2) fallback：泛用搜尋（挑文字最短的可點元素）
    const els = document.querySelectorAll('a,[role="button"],button,li,.btn,[class*="item"],[class*="lesson"]');
    let best = null, bestLen = Infinity;
    for (const el of els) {
      if (panelEl && panelEl.contains(el)) continue;
      const t = normTitle(el.textContent || '');
      if (!t || !visible(el)) continue;
      if (t.includes(target) && t.length < bestLen) { best = el; bestLen = t.length; }
    }
    if (best) { say && say('點擊單元(泛用)：「' + (best.textContent || '').trim().slice(0, 24) + '」'); best.click(); return best; }
    return null;
  }

  // 勾選測驗開始前的「同意條款」checkbox（用旁邊文字鎖定，避免誤勾考題選項）。剛勾起回 true；已勾/沒有回 false。
  // 注意：input 的最近 label（.CheckboxIcon）文字是空的，「我同意」在外層 li 的兄弟 span → context 要抓外層 li。
  function tickConsent(say) {
    const boxes = document.querySelectorAll('input[type="checkbox"]');
    for (const inp of boxes) {
      const ctx = (inp.closest('.renderLabel-wrapitem, .chakra-form-control, li') || {}).textContent || '';
      if (!/我同意|同意遵守|不得對外揭露|公平性和保密性/.test(ctx)) continue;
      const checked = inp.checked || inp.getAttribute('aria-checked') === 'true';
      if (checked) return false; // 已勾，讓流程繼續按「開始測驗」
      (inp.closest('label') || inp).click();
      say && say('✅ 已勾選「我同意」條款');
      return true;
    }
    return false;
  }

  // 進入測驗作答頁：迴圈「點測驗單元 → 勾同意 → 點開始/重新測驗」，直到題目渲染出來
  // opts.title：測驗單元標題（點課程大綱用）；opts.newerThan：要求新一份卷（createQuizSeq 增加）
  let pilotExamTitle = null; // resumePilot / 測驗按鈕會設定，供 navigateToExam 取用
  const EXAM_ENTRY_RE = /開始測驗|開始作答|進入測驗|前往測驗|去測驗|重新測驗|再測一次|再考一次|再次測驗/;
  async function navigateToExam(say, opts = {}) {
    say = say || ((m) => console.log(m));
    const { newerThan } = opts;
    const title = opts.title || pilotExamTitle;
    const t0 = Date.now();
    let last = '';
    while (Date.now() - t0 < 25000) {
      const fresh = newerThan == null || createQuizSeq > newerThan;
      if (fresh && readExam().length > 0) return true;
      // 同意頁：先勾條款；勾的這一輪先不按「開始」，下一輪 checkbox 已勾再按（避開 React 競態）
      if (tickConsent(say)) { await sleep(500); continue; }
      const btn = findBtn(EXAM_ENTRY_RE); // 中間頁可能有「開始測驗 / 重新測驗」
      if (btn) {
        const t = (btn.textContent || '').trim();
        if (t !== last) { say('點擊入口：「' + t + '」'); last = t; }
        btn.click();
      } else if (title) { // 課程頁：點大綱裡的測驗單元
        clickByText(title, (m) => { if (m !== last) { say(m); last = m; } });
      }
      await sleep(900);
    }
    throw new Error('25 秒內找不到進入測驗的路徑（請執行 x104.buttons() 把清單貼給作者）');
  }

  // 主流程（UI 驅動）：進測驗→填答→送出→（必要時）學答案→重新測驗→填正解→送出
  async function autoSolveUI(say) {
    say = say || ((m) => console.log(m));
    let exam = readExam();
    if (!exam.length) {
      // 人還在課程頁、尚未進測驗 → 先自動點進測驗（靠 pilotExamTitle 點大綱裡的測驗單元）
      say('畫面上沒有題目，嘗試自動進入測驗…');
      await navigateToExam(say);
      exam = readExam();
      if (!exam.length) throw new Error('自動進入測驗後仍抓不到題目（請執行 x104.buttons() 把清單貼給作者）。');
    }
    say(`畫面上 ${exam.length} 題。`);

    let { answers, unknown } = answersFromDB(exam);
    if (unknown > 0) {
      say(`題庫缺 ${unknown} 題 → 先丟一份測試卷學答案…`);
      fillExam(exam.map(() => 'A')); // 隨便填：每題第一個
      await sleep(400);
      const seqBefore = createQuizSeq;
      const rid = await clickSubmit(say);
      if (rid) await harvest(rid); // 確保 DB 落地
      say(`已學到 ${Object.keys(loadDB()).length} 題答案 ✅，重新取得新卷…`);
      // 送出後 App 常跳回課程頁/結果頁 → 用 navigateToExam 迴圈重新點進測驗，並要求拿到「新一份卷」
      try {
        await navigateToExam(say, { newerThan: seqBefore });
        await sleep(700);
      } catch (e) {
        say('⚠️ 答案已學會，但自動重新進入測驗失敗：' + e.message);
        say('👉 請手動進入測驗（或按重新測驗），再按一次 🤖 自動解題即可（答案已記住）。');
        return null;
      }
      exam = readExam();
      ({ answers, unknown } = answersFromDB(exam));
      if (unknown > 0) {
        dbg('對不上的題目:', exam.filter((q, i) => !answers[i]));
        throw new Error(`重新取卷後仍有 ${unknown} 題對不上。執行 x104.diag() 看文字差異。`);
      }
    }

    say('填入正解…');
    exam.forEach((q, i) => {
      const picked = (answers[i] || '').split('').map((L) => {
        const o = q.options.find((op) => op.letter === L);
        return o ? o.text : '?';
      });
      dbg(`[fill] Q${i + 1} 填:${answers[i]} → ${JSON.stringify(picked)}`);
    });
    fillExam(answers);
    await sleep(500);
    const rid = await clickSubmit(say);
    say(`✅ 已送出${rid ? '（result_id ' + rid + '）' : ''}，畫面會顯示成績。`);
    return rid;
  }

  // ---------- 完課動作 ----------
  // 對單一單元送出 is_finish:true（影片/教材標記完課）
  async function finishUnit(unit, courseId) {
    const body = { course_id: courseId, [unit.id_name]: unit.id_value, time: unit.time, is_finish: true };
    const res = await post(API_PROGRESS, body);
    return res && res.code === 200;
  }

  // =====================================================================
  //  x104.* 命名空間指令（在 Console 輸入 x104.help() 查看）
  // =====================================================================
  // 列出單元（純文字）
  async function cmdList() {
    const { pk, courseId, units } = await loadDetail();
    console.log(`product_key: ${pk}  course_id: ${courseId}`);
    const v = units.filter((u) => u.kind === 'video').length;
    const z = units.filter((u) => u.kind === 'quiz').length;
    console.log(`🎬 影片 ${v} ・ 📝 測驗 ${z}（共 ${units.length} 單元）`);
    units.forEach((u, i) =>
      console.log(`${i + 1}. ${u.kind === 'quiz' ? '📝' : '🎬'} [${u.is_finish ? '已完成' : '未完成'}] ${u.title}  (${u.id_name}=${u.id_value})`)
    );
    return units;
  }
  // 抓測驗題目（複製成純文字）
  async function cmdExam() {
    const exam = readExam();
    if (!exam.length) { console.warn('這頁沒抓到測驗題目（請在「課程測驗」作答頁執行）。'); return; }
    const text = examToText(exam);
    console.log(text);
    try { await navigator.clipboard.writeText(text); console.log('✅ 已複製到剪貼簿。'); } catch (e) {}
    return exam;
  }
  // 完課影片。預設只做「未完成的影片」、不含測驗（純 console）。
  // 加 '--force'（或 true / {force:true}）→ 連已完成影片都重打 ＋ 測驗也重做，
  //   改走面板的共用流程 runFinishAll（含鎖課 reload→自動接手解題）。
  async function cmdFinishAll(arg) {
    const force = arg === '--force' || arg === true || (arg && arg.force === true);
    if (force) {
      console.log('[x104] --force：重做所有影片（含已完成）＋測驗，改走面板共用流程…');
      return runFinishAll(true);
    }
    const { courseId, units } = await loadDetail();
    const todo = units.filter((u) => u.kind === 'video' && !u.is_finish);
    console.log(`開始完課 ${todo.length} 部影片…（要連已完成影片＋測驗一起重做請用 x104.finishAll('--force')）`);
    let ok = 0;
    for (const u of todo) {
      try { if (await finishUnit(u, courseId)) { ok++; console.log('✅ ' + u.title); } else console.log('❌ ' + u.title); }
      catch (e) { console.log('❌ ' + u.title + ' ' + e.message); }
      await sleep(DELAY_MS);
    }
    console.log(`完成 ${ok}/${todo.length}。`);
    return ok;
  }
  // 半自動：讀畫面當下這份卷 → 用 DB 算答案 → 印出對應 → 填上（不送出，人工核對後自己按送出）
  function cmdFill() {
    const exam = readExam();
    if (!exam.length) { console.error('這頁沒抓到題目，請在「作答頁」執行。'); return; }
    const { answers, unknown } = answersFromDB(exam);
    exam.forEach((q, i) => {
      const key = loadDB()[dbKey(q.title, q.options.map((o) => o.text))];
      const picked = (answers[i] || '').split('').map((L) => {
        const o = q.options.find((op) => op.letter === L); return o ? o.text : '?';
      });
      console.log(`[fill] Q${i + 1} 命中DB:${key ? 'Y' : 'N'} 填:${answers[i] || '(空)'} → ${JSON.stringify(picked)} | DB正解:${JSON.stringify(key)}`);
    });
    if (unknown > 0) console.warn(`⚠️ 有 ${unknown} 題在 DB 找不到答案，請先跑過一次學習（測試卷提交）。`);
    fillExam(answers);
    console.log('✅ 已填入（未送出）。請肉眼核對畫面後，自己按「提交測驗」。');
  }
  // 列出頁面所有按鈕文字（診斷用）
  function cmdButtons() {
    const els = document.querySelectorAll(BTN_SEL);
    const out = [];
    els.forEach((el) => { const t = (el.textContent || '').trim(); if (t) out.push(`${visible(el) ? '👁' : '·'}${el.disabled ? '🚫' : ''} "${t}"`); });
    console.log('頁面按鈕（👁可見 🚫disabled）：\n' + out.join('\n'));
    return out;
  }
  // 診斷：不提交，列出每題 title 是否命中 DB、選項是否對得上
  async function cmdDiag() {
    const quiz = await freshQuiz();
    const db = loadDB();
    console.log('DB 已學題數:', Object.keys(db).length);
    if (!quiz.questions) { console.error('找不到題目結構，raw=', quiz.raw); return; }
    quiz.questions.forEach((q, i) => {
      const optsRaw = (q.content || []).map((o) => o.name);
      const key = db[dbKey(q.title, optsRaw)];
      const optKeys = optsRaw.map(normOpt);
      const matched = key ? optKeys.filter((o) => key.includes(o)) : [];
      console.log(`--- Q${i + 1} 命中題庫:${key ? 'Y' : 'N'} 對到${matched.length}個 ---`);
      console.log('  本卷原始選項:', JSON.stringify(optsRaw));
      console.log('  DB存的正解  :', JSON.stringify(key));
    });
    console.log('temp_id:', quiz.temp_id);
  }
  // dump 最近一次提交的 quizResult 原始結構
  async function cmdDumpResult(rid) {
    rid = rid || window.__x104lastRid;
    if (!rid) { console.error('沒有 result_id，請先提交一次測驗（或傳入 rid）。'); return; }
    const r = await fetch('/api/elearning/quizResult/detail/' + rid, { credentials: 'include' }).then((x) => x.json());
    const d = r.data || r;
    console.log('result 頂層 keys:', Object.keys(d));
    console.log('分數相關:', JSON.stringify({ score: d.score, total_score: d.total_score, pass: d.pass, is_pass: d.is_pass }));
    const qs = d.answer_content || [];
    [0, 1].forEach((i) => {
      const q = qs[i]; if (!q) return;
      console.log(`=== Q${i + 1} 全部欄位 ===`, JSON.stringify({ ...q, content: undefined }));
      console.log(`Q${i + 1} 每個選項完整物件:`, JSON.stringify(q.content));
    });
    return d;
  }
  // 清空題庫
  function cmdClearDB() {
    localStorage.removeItem(DB_KEY);
    console.log('✅ 題庫已清空，下次解題會重新學答案。');
  }
  // 診斷：印出每個單元跟「鎖定 / 前置 / 順序 / 狀態」相關的原始 API 欄位
  // 用來判斷某課的測驗到底有沒有真的鎖（而不是用「影片是否全完課」去猜）。
  async function cmdLocks() {
    const { pk, data } = await loadDetail();
    console.log('product_key:', pk);
    const RE = /lock|enable|disable|require|prerequisite|order|seq|status|finish|allow|can_|access|unlock|condition|depend|pre_/i;
    const rows = [];
    (data.chapter || []).forEach((ch, ci) => {
      (ch.content || []).forEach((u) => {
        const kind = u.id_name === 'quiz_id' ? '📝測驗'
          : (u.id_name === 'video_id' || u.id_name === 'material_id') ? '🎬影片' : (u.id_name || '?');
        const picked = {};
        Object.keys(u).forEach((k) => { if (RE.test(k) && typeof u[k] !== 'object') picked[k] = u[k]; });
        rows.push({ ch: ci, kind, title: (u.name || u.title || '').slice(0, 24), ...picked });
      });
    });
    console.table(rows);
    const topFlags = {};
    Object.keys(data).forEach((k) => { if (RE.test(k) && typeof data[k] !== 'object') topFlags[k] = data[k]; });
    console.log('課程頂層可能相關旗標:', JSON.stringify(topFlags));
    console.log('（把這份貼給我，特別注意 📝測驗 那列有沒有像 isLock / enable / require 之類、且值能區分「鎖/沒鎖」的欄位）');
    return rows;
  }
  // 診斷：攤開每個測驗單元的「所有純量欄位」(content 與 data.quiz[] meta 兩邊)，
  // 用來確定「及格」怎麼判——哪個是及格分、哪個是你的最高分、finish_status 代表什麼。
  async function cmdScores() {
    const { data } = await loadDetail();
    const quizMeta = {};
    (data.quiz || []).forEach((q) => { if (q.quiz_id != null) quizMeta[q.quiz_id] = q; });
    const flat = (o) => { const r = {}; Object.keys(o || {}).forEach((k) => { if (typeof o[k] !== 'object') r[k] = o[k]; }); return r; };
    const quizzes = [];
    (data.chapter || []).forEach((ch) => (ch.content || []).forEach((u) => { if (u.id_name === 'quiz_id') quizzes.push(u); }));
    if (!quizzes.length) { console.warn('這課沒有測驗單元。'); return; }
    quizzes.forEach((u, i) => {
      const m = quizMeta[u.id_value] || {};
      console.log(`=== 測驗${i + 1}「${(u.name || '').slice(0, 24)}」 id_value=${u.id_value} ===`);
      console.log('  content:', JSON.stringify(flat(u)));
      console.log('  meta   :', JSON.stringify(flat(m)));
    });
    console.log('（把這份貼給我：我要看哪個欄位是「及格分」、哪個是「你的最高分」，值能區分及格/不及格）');
    return quizzes;
  }
  // 開關除錯訊息（存 localStorage，重載後仍有效）
  function cmdDebug(on) {
    DEBUG = on === undefined ? !DEBUG : !!on;
    localStorage.setItem(DEBUG_KEY, DEBUG ? '1' : '0');
    console.log('[x104] 除錯訊息 ' + (DEBUG ? '已開啟 ✅（重載後仍有效，再打 x104.debug(false) 關閉）' : '已關閉'));
    return DEBUG;
  }

  // 排查指令集中入口（CLI 風格 subcommand）：x104.dx('<子指令>', ...args)
  // 不帶參數 / 'help' / 'list' → 列出可用子指令。debug 另保留 x104.debug 別名。
  const DX_SUBS = [
    ['buttons', cmdButtons, '', '列出頁面上所有按鈕'],
    ['diag', cmdDiag, '', '比對題庫 vs 當前考卷的文字差異'],
    ['scores', cmdScores, '', '印出測驗單元的分數/通過欄位（判斷及格）'],
    ['locks', cmdLocks, '', '印出各單元的鎖定/前置原始欄位（判斷有沒有真的鎖）'],
    ['dump', cmdDumpResult, '(rid?)', 'dump 成績原始結構'],
    ['cleardb', cmdClearDB, '', '清空已學題庫'],
    ['debug', cmdDebug, '(on?)', '開關除錯訊息（= x104.debug；不帶參數=切換）'],
  ];
  const DX = {};
  DX_SUBS.forEach(([name, fn]) => { DX[name] = fn; });
  function cmdDx(sub, ...args) {
    if (!sub || sub === 'help' || sub === 'list') {
      console.log('%c排查子指令 — x104.dx(\'<子指令>\', ...args)', 'font-weight:bold;color:#0a8f5b');
      DX_SUBS.forEach(([name, , sig, desc]) =>
        console.log(`%c  x104.dx('${name}'${sig ? ', ' + sig.replace(/[()]/g, '') : ''})%c — ${desc}`,
          'color:#1a4fed;font-weight:bold', 'color:inherit'));
      return;
    }
    const fn = DX[String(sub).toLowerCase()];
    if (!fn) { console.error(`未知排查子指令「${sub}」。可用：${Object.keys(DX).join(', ')}（或 x104.dx() 看說明）`); return; }
    return fn(...args);
  }

  // 指令說明表（help 用，與下方註冊保持同步）
  const COMMANDS = [
    ['自動完成', 'solve()', '自動解題：自己進測驗→學答案→填正解→送出（= 面板 🤖）'],
    ['自動完成', "finishAll('--force'?)", "完課未完成影片；加 '--force' 連已完成影片＋測驗一起強制重做"],
    ['自動完成', 'list()', '列出單元與完成狀態'],
    ['手動 / 半自動', 'fill()', '用題庫填答但「不送出」，給你人工核對'],
    ['手動 / 半自動', 'exam()', '抓畫面題目文字並複製到剪貼簿'],
    ['手動 / 半自動', 'gotoExam(title?)', '只負責導航進測驗作答頁'],
    ['手動 / 半自動', 'readExam()', '讀出畫面題目（回傳陣列）'],
    ['手動 / 半自動', 'fillExam(ans)', '手動填答，例：x104.fillExam(["AC","B","A"])'],
    ['手動 / 半自動', 'solveApi()', '純 API 解題（不走畫面，UI 流程壞掉時的後備）'],
    ['排查', "dx('<子指令>'?)", "排查集中入口：buttons / diag / scores / locks / dump / cleardb / debug（不帶參數列出）"],
  ];
  function cmdHelp() {
    console.log('%c104 課程助手 — 指令清單（x104.*）', 'font-weight:bold;font-size:14px;color:#1a4fed');
    let g = '';
    COMMANDS.forEach(([group, sig, desc]) => {
      if (group !== g) { g = group; console.log('%c【' + group + '】', 'font-weight:bold;color:#0a8f5b'); }
      console.log('%c  x104.' + sig + '%c — ' + desc, 'color:#1a4fed;font-weight:bold', 'color:inherit');
    });
    cmdDx(); // 接著印出排查子指令的完整呼叫方式（x104.dx('buttons') 等）
    console.log('%c日常用右下角面板即可；以上是進階 / 排查用指令。', 'color:#999');
  }

  // 註冊命名空間（取代一堆 window.xxx 全域）
  const x104 = {
    help: cmdHelp,
    solve: autoSolveUI,
    solveApi: autoSolveApi,
    finishAll: cmdFinishAll,
    list: cmdList,
    exam: cmdExam,
    fill: cmdFill,
    readExam,
    fillExam,
    gotoExam: (title) => navigateToExam(null, { title }),
    dx: cmdDx,            // 排查集中入口：x104.dx('buttons' | 'diag' | 'scores' | 'locks' | 'dump' | 'cleardb' | 'debug', ...)
    debug: cmdDebug,      // 常用，保留別名（= x104.dx('debug', ...)）
  };
  window.x104 = x104;
  console.log('%c[104 課程助手] 已載入 v3.0.0，輸入 x104.help() 看指令', 'color:#1a4fed');

  // =====================================================================
  //  UI 面板
  // =====================================================================
  const panel = document.createElement('div');
  panel.style.cssText = [
    'position:fixed', 'right:16px', 'bottom:16px', 'z-index:999999',
    'background:#fff', 'border:1px solid #d0d0d0', 'border-radius:10px',
    'box-shadow:0 4px 16px rgba(0,0,0,.18)', 'width:320px', 'font:13px/1.5 -apple-system,system-ui,sans-serif',
    'color:#222', 'overflow:hidden',
  ].join(';');
  panel.innerHTML = `
    <div style="background:#1a4fed;color:#fff;padding:8px 12px;font-weight:600;display:flex;justify-content:space-between;align-items:center;cursor:move" id="x104-head">
      <span>104 課程助手</span>
      <span style="cursor:pointer" id="x104-min">—</span>
    </div>
    <div id="x104-body" style="padding:10px 12px">
      <div id="x104-summary" style="font-weight:600;margin-bottom:8px;color:#333">讀取中…</div>
      <div id="x104-units" style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px"></div>
      <button id="x104-all" style="width:100%;padding:7px;border:none;background:#1a4fed;color:#fff;border-radius:6px;cursor:pointer;font-weight:600;margin-bottom:6px">⚡ 一鍵全部完成（影片＋測驗）</button>
      <div id="x104-log" style="max-height:160px;overflow:auto;background:#f6f7f9;border-radius:6px;padding:6px 8px;white-space:pre-wrap;word-break:break-all;font-size:12px;color:#444">初始化中…</div>
      <div style="margin-top:6px;font-size:11px;color:#999">進階指令：Console 輸入 x104.help()</div>
    </div>`;
  document.body.appendChild(panel);
  panelEl = panel; // 供 clickByText 排除自己

  const logEl = panel.querySelector('#x104-log');
  const log = (msg, append = true) => {
    const line = typeof msg === 'string' ? msg : JSON.stringify(msg);
    dbg(line);
    logEl.textContent = append ? logEl.textContent + '\n' + line : line;
    logEl.scrollTop = logEl.scrollHeight;
  };
  dbg('面板已建立');

  // 收合 / 展開（展開時自動移到不會被視窗截斷的位置）
  const bodyEl = panel.querySelector('#x104-body');
  function ensureInView() {
    // 展開後高度才確定，等 layout 完成再量
    requestAnimationFrame(() => {
      const r = panel.getBoundingClientRect();
      const margin = 8;
      let top = r.top;
      if (r.bottom > window.innerHeight - margin) top = window.innerHeight - r.height - margin;
      if (top < margin) top = margin;
      if (Math.abs(top - r.top) > 1) {
        panel.style.bottom = 'auto';
        panel.style.top = top + 'px';
      }
    });
  }
  function setCollapsed(collapsed) {
    bodyEl.style.display = collapsed ? 'none' : 'block';
    if (!collapsed) ensureInView();
  }
  panel.querySelector('#x104-min').onclick = () => setCollapsed(bodyEl.style.display !== 'none');

  // 拖曳移動
  (function makeDraggable(head) {
    let sx, sy, ox, oy, drag = false;
    head.addEventListener('mousedown', (e) => {
      if (e.target.id === 'x104-min') return;
      drag = true; sx = e.clientX; sy = e.clientY;
      const r = panel.getBoundingClientRect(); ox = r.left; oy = r.top;
      panel.style.right = 'auto'; panel.style.bottom = 'auto';
      panel.style.left = ox + 'px'; panel.style.top = oy + 'px';
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      panel.style.left = ox + e.clientX - sx + 'px';
      panel.style.top = oy + e.clientY - sy + 'px';
    });
    window.addEventListener('mouseup', () => (drag = false));
  })(panel.querySelector('#x104-head'));

  const summaryEl = panel.querySelector('#x104-units');
  const headSummary = panel.querySelector('#x104-summary');
  const allBtn = panel.querySelector('#x104-all');
  let state = { courseId: null, units: [] };

  // 流程進行中（一鍵 / 自動模式）：擋掉每列的解鎖、解題按鈕避免誤觸。
  // 用 summaryEl 整層 pointer-events 一次擋；render() 只清 innerHTML、不動元素自身 style，
  // 故 busy 狀態跨重繪仍有效（重載則由 resumePilot 重新設定）。
  const setBusy = (b) => {
    allBtn.disabled = b;
    summaryEl.style.pointerEvents = b ? 'none' : '';
    summaryEl.style.opacity = b ? '0.45' : '';
  };

  const smallBtn = (label, bg, disabled) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.disabled = !!disabled;
    b.style.cssText = `padding:4px 10px;border:none;border-radius:6px;font-size:12px;white-space:nowrap;cursor:${disabled ? 'not-allowed' : 'pointer'};background:${disabled ? '#cfcfcf' : bg};color:#fff`;
    return b;
  };

  // 重新讀取章節並重建單元列表
  async function render() {
    headSummary.textContent = '讀取章節…';
    summaryEl.innerHTML = '';
    let units, courseId, needFinish;
    try {
      ({ courseId, units, needFinish } = await loadDetail());
    } catch (e) {
      headSummary.textContent = '❌ ' + e.message;
      return;
    }
    state = { courseId, units, needFinish };
    const videos = units.filter((u) => u.kind === 'video');
    const quizzes = units.filter((u) => u.kind === 'quiz');
    headSummary.textContent = `🎬 影片 ${videos.length} ・ 📝 測驗 ${quizzes.length}`
      + (quizzes.length ? (needFinish ? '（需依序完課）' : '（測驗未鎖，可直接解）') : '');
    const allVideosDone = videos.every((u) => u.is_finish);

    units.forEach((u, i) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px';
      const icon = u.kind === 'quiz' ? '📝' : '🎬';
      const name = document.createElement('span');
      name.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      name.textContent = `${i + 1}. ${icon} ${u.title}`;
      name.title = u.title;
      row.appendChild(name);

      if (u.kind === 'quiz') {
        // 測驗永遠保留按鈕：平台「作答過即標完成」(finish_status=1)，沒及格時也會顯示完成，
        // 所以即使 is_finish 也要能重考；need_finish=1 的課仍需先完課所有影片才解鎖。
        if (u.is_finish) {
          const ok = document.createElement('span');
          ok.textContent = '✅';
          row.appendChild(ok);
        }
        const locked = needFinish && !allVideosDone;
        const btn = smallBtn(u.is_finish ? '🔄 重考' : '🤖 自動解題', '#0a8f5b', locked);
        btn.title = locked ? '此課需先完課所有影片才能測驗'
          : (u.is_finish ? '重新自動解題（沒及格或想刷分時用）' : '自動填答並送出');
        btn.onclick = async () => {
          if (!confirm('自動解題：用畫面上的考卷自動填答並送出。\n若題庫未學過會先丟測試卷、重新測驗再作答。\n確定執行？')) return;
          pilotExamTitle = u.title; // 供重新取卷時點回此測驗單元
          log('開始自動解題（UI 模式）…', false);
          try {
            await autoSolveUI((m) => log(m));
            await sleep(DELAY_MS); // 等平台把分數/完成狀態寫入後再重讀
            log('重新讀取分數…', false);
            await render();
          }
          catch (e) { log('❌ ' + e.message); log('提示：x104.buttons() 檢查按鈕、x104.diag() 檢查題庫。'); }
        };
        row.appendChild(btn);
      } else if (u.is_finish) {
        const ok = document.createElement('span');
        ok.textContent = '✅';
        row.appendChild(ok);
      } else {
        // 影片解鎖：只有 need_finish=1 的課才施加順序防呆；need_finish=0 的課可自由解鎖。
        const priorDone = units.slice(0, i).every((p) => p.is_finish);
        const locked = needFinish && !priorDone;
        const btn = smallBtn('解鎖', '#1a4fed', locked);
        btn.title = locked ? '請先完成上一個單元' : '標記完課';
        btn.onclick = async () => {
          btn.disabled = true; btn.textContent = '解鎖中…';
          log(`解鎖：${u.title}`, false);
          try {
            if (await finishUnit(u, courseId)) { log('✅ 完成（平台原生畫面需重整網頁才會同步）'); await render(); }
            else { log('❌ 失敗'); btn.disabled = false; btn.textContent = '解鎖'; }
          } catch (e) { log('❌ ' + e.message); btn.disabled = false; btn.textContent = '解鎖'; }
        };
        row.appendChild(btn);
      }
      summaryEl.appendChild(row);
    });

    if (!units.length) { headSummary.textContent = '⚠️ 沒抓到單元'; log('結構可能不同，執行 x104.list() 看 console。', false); }
    else if (logEl.textContent === '初始化中…') log('就緒。', false);
  }

  // 一鍵全部完成（影片＋測驗）：完課影片 → 若有測驗，設 pilot 旗標並重載 →
  // 重載後（平台鎖已解開）resumePilot 自動接手進測驗解題。整個過程使用者只按這一顆。
  // force=true：連「已完成」的影片/測驗也重做（供 x104.finishAll('--force')）。
  async function runFinishAll(force) {
    // 取最新章節狀態（避免用到上次 render 的舊資料）。
    let courseId, units, needFinish;
    try { ({ courseId, units, needFinish } = await loadDetail()); }
    catch (e) { return log('❌ ' + e.message); }
    state = { courseId, units, needFinish };

    const videosTodo = units.filter((u) => u.kind === 'video' && (force || !u.is_finish));
    const quiz = units.find((u) => u.kind === 'quiz' && (force || !u.is_finish));
    dbg('⚡ force=', force, 'videosTodo=', videosTodo.length, 'quiz=', quiz ? quiz.title : '(無/已完成)');
    if (!videosTodo.length && !quiz) return log('所有單元皆已完成。');
    const quizMsg = quiz
      ? (needFinish ? '・自動重整網頁後，進入測驗並自動解題' : '・直接進入測驗並自動解題（測驗未鎖）')
      : '・無待處理測驗';
    const title = force ? '一鍵全部完成【強制重做，含已完成項目】' : '一鍵全部完成';
    if (!confirm(`${title}：\n・完課 ${videosTodo.length} 部影片\n${quizMsg}\ncourse_id: ${courseId}\n確定執行？`)) return;
    setBusy(true);
    if (videosTodo.length) {
      log(`開始完課 ${videosTodo.length} 部影片…`, false);
      let ok = 0;
      for (const u of videosTodo) {
        try {
          if (await finishUnit(u, courseId)) { ok++; log('✅ ' + u.title); }
          else log('❌ ' + u.title);
        } catch (e) { log('❌ ' + u.title + ' ' + e.message); }
        await sleep(DELAY_MS);
      }
      log(`影片完課 ${ok}/${videosTodo.length}。`);
    }
    if (quiz && needFinish) {
      // 有鎖課：測驗鎖定狀態快取在 React，需 reload 同步後由 resumePilot 接手解題。
      setPilot({ active: true });
      log('🔄 重新整理網頁以解鎖測驗，重載後會自動進入測驗解題…');
      await sleep(1500);
      location.reload();
    } else if (quiz) {
      // 沒鎖課：測驗本來就能進，免 reload，直接導航 + 解題。
      log('測驗未鎖，直接進入解題…');
      pilotExamTitle = quiz.title;
      try {
        await navigateToExam((m) => log(m), { title: quiz.title });
        await autoSolveUI((m) => log(m));
        await sleep(DELAY_MS); // 等平台把分數寫入後再重讀
        log('重新讀取分數…', false);
      } catch (e) {
        log('❌ ' + e.message);
        log('提示：x104.buttons() 檢查按鈕、x104.diag() 檢查題庫。');
      }
      setBusy(false);
      await render();
      log('🎉 全部完成！');
    } else {
      log('🎉 全部完成！');
      setBusy(false);
      await render();
    }
  }
  allBtn.onclick = () => runFinishAll(false);

  // 重載後自動接手：進測驗 → 自動解題
  async function resumePilot() {
    const p = loadPilot();
    dbg('resumePilot 檢查 pilot=', JSON.stringify(p));
    if (!p || !p.active) return;
    clearPilot(); // 消費掉，避免重載迴圈
    const q = (state.units || []).find((u) => u.kind === 'quiz' && !u.is_finish) || (state.units || []).find((u) => u.kind === 'quiz');
    pilotExamTitle = q ? q.title : null;
    log('🚀 自動模式：影片已完課，正在進入測驗' + (q ? `「${q.title}」` : '') + '…', false);
    setBusy(true); // 重載後自動模式仍在跑，續擋每列按鈕避免誤觸
    try {
      await navigateToExam((m) => log(m), { title: pilotExamTitle });
      log('已進入測驗，開始自動解題…');
      await autoSolveUI((m) => log(m));
      await sleep(DELAY_MS); // 等平台把分數/完成狀態寫入後再重讀
      log('重新讀取分數…', false);
      setBusy(false);
      await safeRender();
      log('🎉 流程結束（請確認上方成績）。');
    } catch (e) {
      log('❌ 自動進入測驗失敗：' + e.message);
      log('提示：x104.buttons() 檢查按鈕、x104.diag() 檢查題庫。');
      setBusy(false);
    }
  }

  // 防重入：watcher 與按鈕都可能觸發 render，避免重疊呼叫
  let rendering = false;
  const safeRender = async () => {
    if (rendering) return;
    rendering = true;
    try { await render(); }
    catch (e) { console.error('[x104] render 例外：', e); }
    finally { rendering = false; }
  };

  // SPA 換頁偵測（事件驅動，零輪詢）：
  // React 用 history.pushState 換 URL、不重載頁面，原生不發任何事件，
  // 故包裝 pushState/replaceState 在呼叫後通知，再加上監聽 popstate（上下頁）。
  // 有 product_key=課程頁→展開並重畫；沒有=課程列表等非課程頁→自動收合。
  let lastPk = getProductKey();
  const onLocationChange = () => {
    const pk = getProductKey();
    if (pk === lastPk) return; // URL 無實質變化
    dbg('頁面變化：', lastPk, '→', pk);
    lastPk = pk;
    if (pk) {
      setCollapsed(false);
      log('偵測到切換課程，重新讀取…', false);
      safeRender();
    } else {
      setCollapsed(true);
    }
  };
  ['pushState', 'replaceState'].forEach((m) => {
    const orig = history[m];
    history[m] = function (...args) {
      const ret = orig.apply(this, args);
      onLocationChange();
      return ret;
    };
  });
  window.addEventListener('popstate', onLocationChange);

  // 初始：課程頁才展開並 render（+ 接手 pilot）；非課程頁直接收合，不必抓資料。
  if (getProductKey()) {
    dbg('啟動 render()…');
    setCollapsed(false);
    render()
      .then(() => { dbg('render() 完成，呼叫 resumePilot()'); return resumePilot(); })
      .catch((e) => console.error('[x104] render/resumePilot 例外：', e));
  } else {
    dbg('非課程頁，面板收合');
    setCollapsed(true);
  }
})();
