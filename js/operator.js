/* 운영자 화면. 상태의 주인: 단계를 넘기고 관객 화면에 state를 보낸다.
 * 관객이 고른 번호·정답 여부는 이 화면 안에만 두고 관객 화면으로 보내지 않는다.
 * 기록은 오늘 관객 수와 HUMAN / NON-HUMAN 횟수만 브라우저 저장소에 숫자로 남긴다.
 * 행동 검사 기록(반응 확인/없음, 메모)은 지금 관객 것만 두고 '처음부터'를 누르면 지운다.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const STATE_KEY = 'hv-operator-state';
  const STATS_KEY = 'hv-operator-stats';

  let config = null;
  let channel = null;
  let steps = [];
  let idx = {};

  let state = null; // { date, stepIndex, receipt, flash, flashDone, choice, record, memo, stepStartedAt, sessionStartedAt, rev }
  let stats = null; // { date, seq, total, human, nonhuman }

  let lastAudienceStatus = null;
  let lastAudienceAt = 0;
  let localMissing = [];
  let resetArmedUntil = 0;
  let resetTimer = 0;
  let camStream = null;
  let screenDetails = null; // 크롬 창 관리(Window Management) — 게스트 모니터 찾기
  let openNote = null;      // { text, level } 관객 화면 열기 결과 안내

  /* ---------- 저장 ---------- */

  function loadJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function saveJSON(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* 저장 실패는 무시 */ }
  }

  function loadStats() {
    const today = HV.todayKey();
    const s = loadJSON(STATS_KEY);
    stats = s && s.date === today ? s : { date: today, seq: 0, total: 0, human: 0, nonhuman: 0 };
  }
  function saveStats() { saveJSON(STATS_KEY, stats); }

  function issueReceipt() {
    // 날짜가 바뀌었으면 순번을 다시 1부터
    if (stats.date !== HV.todayKey()) stats = { date: HV.todayKey(), seq: 0, total: 0, human: 0, nonhuman: 0 };
    stats.seq += 1;
    saveStats();
    return HV.formatReceipt(config, stats.seq);
  }

  function freshState(keepReceipt) {
    return {
      date: HV.todayKey(),
      stepIndex: 0,
      receipt: keepReceipt || issueReceipt(),
      flash: true,
      flashDone: false,
      choice: null,
      record: {},  // { T1: 'yes' | 'no' } — 관객 화면으로 보내지 않음
      memo: '',
      stepStartedAt: Date.now(),
      sessionStartedAt: null,
      rev: 0,
    };
  }

  function loadState() {
    const s = loadJSON(STATE_KEY);
    if (s && s.date === HV.todayKey() && typeof s.stepIndex === 'number' && s.stepIndex < steps.length) {
      state = s;
      if (!state.record || typeof state.record !== 'object') state.record = {};
      if (typeof state.memo !== 'string') state.memo = '';
    } else {
      state = freshState();
    }
    saveState();
  }
  function saveState() { saveJSON(STATE_KEY, state); }

  /* ---------- 시작 ---------- */

  async function init() {
    try {
      config = await HV.loadConfig();
    } catch (err) {
      $('cue-text').textContent = err.message + ' — 로컬 서버(localhost)로 열었는지 확인하세요.';
      return;
    }
    steps = config.steps;
    steps.forEach((s, i) => { idx[s.code] = i; });

    loadStats();
    loadState();

    buildSteps();
    buildNums();
    buildRecord();
    buildPreview();
    bindControls();

    channel = HV.createChannel(onMessage);
    broadcast();
    setInterval(broadcast, 2000); // 놓친 메시지가 있어도 관객 화면이 따라오도록
    setInterval(tick, 250);

    startCamera();
    checkFiles();
    prepareScreens();
    render();
  }

  function step() { return steps[state.stepIndex]; }

  function broadcast() {
    if (!channel) return;
    channel.send('state', {
      step: step().code,
      receipt: state.receipt,
      flash: state.flash,
      flashDone: state.flashDone,
      rev: state.rev,
    });
  }

  function commit() {
    state.rev += 1;
    saveState();
    broadcast();
    render();
  }

  /* ---------- 동작 ---------- */

  function goTo(code) {
    state.stepIndex = idx[code];
    state.stepStartedAt = Date.now();
    if (code === 'S1') state.sessionStartedAt = Date.now();
    else if (state.stepIndex > 0 && state.sessionStartedAt == null) state.sessionStartedAt = Date.now();
  }

  function next() {
    const s = step();
    if (s.code === 'J' || s.view === 'move' || state.stepIndex >= steps.length - 1) return;
    const target = steps[state.stepIndex + 1];
    if (!target || target.view === 'move') return; // M은 번호 입력으로만
    goTo(target.code);
    commit();
  }

  function choose(n) {
    if (step().code !== 'J' || state.choice != null) return;
    state.choice = n;
    const human = n === Number(config.answer);
    stats.total += 1;
    if (human) stats.human += 1; else stats.nonhuman += 1;
    saveStats();
    const move = steps.find((s) => s.view === 'move');
    goTo(move ? move.code : 'J');
    commit();
  }

  function rejudge() {
    if (state.choice == null) return;
    const human = state.choice === Number(config.answer);
    stats.total = Math.max(0, stats.total - 1);
    if (human) stats.human = Math.max(0, stats.human - 1); else stats.nonhuman = Math.max(0, stats.nonhuman - 1);
    saveStats();
    state.choice = null;
    goTo('J');
    commit();
  }

  /* ---------- 접수번호 끝 번호 직접 바꾸기 (대기 S0에서만) ---------- */

  function canEditReceipt() { return state.stepIndex === 0; }

  function receiptPrefix() {
    const r = HV.formatReceipt(config, 0);
    return r.slice(0, r.length - 2);
  }

  function openReceiptEdit() {
    if (!canEditReceipt()) return;
    const box = $('receipt-edit');
    $('re-prefix').textContent = receiptPrefix();
    const cur = /(\d+)$/.exec(state.receipt);
    $('re-num').value = cur ? cur[1] : '';
    $('re-stats').checked = true;
    $('re-note').textContent = '1–99. 다음 관객은 이 번호 +1부터 받습니다.';
    $('re-note').classList.remove('bad');
    box.classList.remove('hidden');
    $('re-num').focus();
    $('re-num').select();
  }

  function closeReceiptEdit() { $('receipt-edit').classList.add('hidden'); }

  function applyReceiptEdit() {
    const n = Number($('re-num').value.trim());
    if (!Number.isInteger(n) || n < 1 || n > 99) {
      $('re-note').textContent = '1부터 99 사이 숫자를 넣으세요.';
      $('re-note').classList.add('bad');
      $('re-num').focus();
      return;
    }
    if (!canEditReceipt()) { closeReceiptEdit(); return; }
    const today = HV.todayKey();
    if (stats.date !== today) stats = { date: today, seq: 0, total: 0, human: 0, nonhuman: 0 };
    stats.seq = n;
    if ($('re-stats').checked) { stats.total = 0; stats.human = 0; stats.nonhuman = 0; }
    saveStats();
    state.receipt = HV.formatReceipt(config, n);
    closeReceiptEdit();
    commit();
  }

  function bindReceiptEdit() {
    $('receipt').addEventListener('click', (e) => {
      e.currentTarget.blur();
      if ($('receipt-edit').classList.contains('hidden')) openReceiptEdit(); else closeReceiptEdit();
    });
    $('re-ok').addEventListener('click', applyReceiptEdit);
    $('re-cancel').addEventListener('click', closeReceiptEdit);
    $('re-num').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 2); });
    $('re-num').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyReceiptEdit(); }
      if (e.key === 'Escape') { e.preventDefault(); closeReceiptEdit(); }
    });
    document.addEventListener('mousedown', (e) => {
      const box = $('receipt-edit');
      if (!box.classList.contains('hidden') && !box.contains(e.target) && e.target !== $('receipt')) closeReceiptEdit();
    });
  }

  /* ---------- 행동 검사 기록 ---------- */

  function rec() { return config.record || {}; }
  function recTests() { return (rec().tests || []).filter((c) => c in idx); }

  // 같은 버튼을 다시 누르면 선택 취소
  function mark(code, value) {
    state.record[code] = state.record[code] === value ? null : value;
    saveState();
    render();
  }

  let memoTimer = 0;
  function onMemoInput() {
    state.memo = $('memo').value;
    clearTimeout(memoTimer);
    memoTimer = setTimeout(saveState, 300);
  }

  // 대본 ③: 모두 '반응 확인'이면 all, 하나라도 '반응 없음'이면 some, 고르지 않은 검사가 있으면 null
  function overallResult() {
    const vals = recTests().map((c) => state.record[c]);
    if (vals.some((v) => v === 'no')) return 'some';
    if (vals.length && vals.every((v) => v === 'yes')) return 'all';
    return null;
  }

  // 관객이 안내를 잘 따라 하지 않을 때: 관객 화면에서 지금 단계의 안내 음성을 다시 재생
  function replayVoice() {
    if (!speechTextOf(step()) || (config.tts && config.tts.enabled === false)) return;
    if (channel) channel.send('speak', { step: step().code });
  }

  function speechTextOf(st) {
    if (!st) return '';
    return (st.speech != null ? st.speech : st.instruction) || '';
  }

  function toggleFlash() {
    state.flash = !state.flash;
    commit();
  }

  function pressReset() {
    const now = Date.now();
    if (now < resetArmedUntil) {
      resetArmedUntil = 0;
      clearTimeout(resetTimer);
      doReset();
      return;
    }
    resetArmedUntil = now + 3000;
    renderResetButton();
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { resetArmedUntil = 0; renderResetButton(); }, 3000);
  }

  function doReset() {
    // 대기 화면에서 아무것도 진행하지 않았다면 접수번호를 그대로 쓴다
    const keep = state.stepIndex === 0 && state.choice == null ? state.receipt : null;
    const rev = state.rev;
    state = freshState(keep);
    state.rev = rev;
    commit();
  }

  /* ---------- 메시지 ---------- */

  function onMessage(msg) {
    if (msg.type === 'hello') {
      broadcast();
    } else if (msg.type === 'status' && msg.role === 'audience') {
      lastAudienceStatus = msg;
      lastAudienceAt = Date.now();
      renderStatus();
    } else if (msg.type === 'flashed') {
      if (!state.flashDone && (!msg.receipt || msg.receipt === state.receipt)) {
        state.flashDone = true;
        commit();
      }
    }
  }

  /* ---------- 웹캠 (반전 없이 표시만) ---------- */

  async function startCamera() {
    if (camStream) camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
    window.HVOperatorCamera = null;
    setCam(false, '카메라 연결 중');
    try {
      const stream = await HV.openCamera(config);
      camStream = stream;
      window.HVOperatorCamera = stream; // 미리보기(같은 주소의 iframe)가 같이 쓴다
      const v = $('cam');
      v.srcObject = stream;
      v.play().catch(() => {});
      stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => setCam(false)));
      setCam(true);
    } catch (err) {
      setCam(false);
    }
  }

  function setCam(on, label) {
    $('cam-off').classList.toggle('hidden', on);
    $('cam-off').textContent = label || 'CAMERA OFFLINE';
    renderStatus();
  }

  function camOn() {
    return !!(camStream && camStream.getVideoTracks().some((t) => t.readyState === 'live'));
  }

  function reconnectCamera() {
    startCamera();
    if (channel) channel.send('camera-retry');
  }

  /* ---------- 관객 화면 열기: 게스트 모니터에 전체 화면으로 ---------- */

  const hasScreenApi = 'getScreenDetails' in window;

  // 이미 '창 관리'를 허용했다면 시작할 때 모니터 목록을 받아 둔다
  async function prepareScreens() {
    if (!hasScreenApi) return;
    try {
      const p = await navigator.permissions.query({ name: 'window-management' });
      if (p.state === 'granted') watchScreens(await window.getScreenDetails());
    } catch (e) { /* 버튼을 누를 때 다시 시도 */ }
  }

  function watchScreens(sd) {
    screenDetails = sd;
    sd.addEventListener('screenschange', renderStatus);
    renderStatus();
  }

  // 운영자 창이 떠 있는 화면이 아닌 화면. 여러 개면 내장 화면이 아닌 쪽
  function guestScreen() {
    if (!screenDetails) return null;
    const others = screenDetails.screens.filter((sc) => sc !== screenDetails.currentScreen);
    return others.find((sc) => !sc.isInternal) || others[0] || null;
  }

  async function openAudience() {
    // 열려 있는 관객 화면은 닫고 새로 연다 (멈춘 화면 복구도 이 버튼으로)
    if (channel) channel.send('close-audience');

    if (hasScreenApi && !screenDetails) {
      try { watchScreens(await window.getScreenDetails()); } catch (e) { /* 권한 거부 */ }
    }
    await new Promise((r) => setTimeout(r, 150));

    const target = guestScreen();
    let features = 'popup';
    if (target) {
      features += ',left=' + target.availLeft + ',top=' + target.availTop +
        ',width=' + target.availWidth + ',height=' + target.availHeight + ',fullscreen';
    } else {
      features += ',width=1280,height=720';
    }
    const win = window.open('audience.html', 'hv-audience-' + Date.now(), features);

    if (!win) {
      openNote = { text: '창이 막혔습니다. 관객 화면 열기를 한 번 더 누르세요', level: 'bad' };
    } else if (!hasScreenApi) {
      openNote = { text: '이 브라우저는 모니터 자동 배치가 안 됩니다. 크롬 최신 버전을 쓰세요', level: 'bad' };
    } else if (!screenDetails) {
      openNote = { text: "크롬 '창 관리' 권한이 꺼져 있어 이 화면에 열었습니다. 주소창 왼쪽 아이콘에서 허용", level: 'bad' };
    } else if (!target) {
      openNote = { text: "게스트 모니터를 찾지 못해 이 화면에 열었습니다. 케이블과 '확장' 모드 확인", level: 'bad' };
    } else {
      openNote = null;
    }
    renderStatus();
  }

  /* ---------- 파일 점검 ---------- */

  async function checkFiles() {
    const files = [];
    steps.forEach((s) => HV.videoFiles(config, s).forEach((f) => files.push(f)));
    files.push(config.beep);
    const missing = [];
    await Promise.all(files.map(async (f) => {
      try {
        const res = await fetch(f, { method: 'HEAD', cache: 'no-store' });
        if (!res.ok) missing.push(f.split('/').pop());
      } catch (e) {
        missing.push(f.split('/').pop());
      }
    }));
    localMissing = missing.sort();
    renderStatus();
  }

  /* ---------- 그리기 ---------- */

  function buildSteps() {
    const nav = $('steps');
    nav.innerHTML = '';
    steps.forEach((s) => {
      const c = document.createElement('div');
      c.className = 'chip';
      c.innerHTML = '<b></b><span></span>';
      c.querySelector('b').textContent = s.code;
      c.querySelector('span').textContent = s.name;
      nav.appendChild(c);
    });
  }

  function buildNums() {
    const box = $('nums');
    for (let n = 1; n <= 5; n++) {
      const b = document.createElement('button');
      b.innerHTML = n + '<small>칸 ' + n + '</small>';
      b.addEventListener('click', (e) => { e.currentTarget.blur(); choose(n); });
      box.appendChild(b);
    }
  }

  function buildRecord() {
    const box = $('rec-rows');
    box.innerHTML = '';
    recTests().forEach((code) => {
      const row = document.createElement('div');
      row.className = 'rec-row';
      row.dataset.code = code;
      const name = document.createElement('div');
      name.className = 'rec-name';
      name.innerHTML = '<b></b><span></span>';
      name.querySelector('b').textContent = code;
      name.querySelector('span').textContent = steps[idx[code]].name;
      row.appendChild(name);
      [['yes', rec().yes || '반응 확인'], ['no', rec().no || '반응 없음']].forEach(([val, label]) => {
        const b = document.createElement('button');
        b.className = 'rec-btn ' + val;
        b.dataset.val = val;
        b.textContent = label;
        b.addEventListener('click', (e) => { e.currentTarget.blur(); mark(code, val); });
        row.appendChild(b);
      });
      box.appendChild(row);
    });
    const memo = $('memo');
    memo.addEventListener('input', onMemoInput);
    memo.addEventListener('blur', saveState);
    memo.addEventListener('keydown', (e) => { if (e.key === 'Escape') memo.blur(); });
  }

  function buildPreview() {
    const box = $('preview-box');
    if (config.operator_preview === false) {
      box.innerHTML = '<div class="preview-off">미리보기 꺼짐 (config.json: operator_preview)</div>';
      return;
    }
    const f = document.createElement('iframe');
    f.src = 'audience.html?preview=1';
    f.title = '관객 화면 미리보기';
    f.tabIndex = -1;
    box.appendChild(f);
  }

  function bindControls() {
    const click = (id, fn) => $(id).addEventListener('click', (e) => { e.currentTarget.blur(); fn(); });
    click('btn-next', next);
    click('btn-rejudge', rejudge);
    click('btn-flash', toggleFlash);
    click('btn-camera', reconnectCamera);
    click('btn-reset', pressReset);
    click('btn-open', openAudience);
    click('btn-speak', replayVoice);
    bindReceiptEdit();

    document.addEventListener('keydown', (e) => {
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target && e.target.closest && e.target.closest('textarea, input')) return; // 메모 입력 중에는 단축키 끔
      if (e.code === 'Space') {
        e.preventDefault();
        next();
        return;
      }
      if (e.code === 'KeyR') {
        e.preventDefault();
        replayVoice();
        return;
      }
      const m = /^(?:Digit|Numpad)([1-5])$/.exec(e.code);
      if (m) {
        e.preventDefault();
        choose(Number(m[1]));
      }
    });
  }

  function fmt(ms) {
    if (ms == null || ms < 0) return '00:00';
    const s = Math.floor(ms / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function tick() {
    const now = Date.now();
    $('t-step').textContent = fmt(now - state.stepStartedAt);
    $('t-session').textContent = state.sessionStartedAt ? fmt(now - state.sessionStartedAt) : '00:00';
    renderStatus();
  }

  function renderResetButton() {
    const b = $('btn-reset');
    const armed = Date.now() < resetArmedUntil;
    b.classList.toggle('armed', armed);
    b.textContent = armed ? '한 번 더 누르면 처음부터' : '처음부터';
  }

  function render() {
    const s = step();

    // 단계 표시
    [...$('steps').children].forEach((c, i) => {
      c.classList.toggle('now', i === state.stepIndex);
      c.classList.toggle('done', i < state.stepIndex);
    });

    $('receipt').textContent = state.receipt;
    const editable = canEditReceipt();
    $('receipt').classList.toggle('editable', editable);
    $('receipt').title = editable ? '눌러서 끝 번호 바꾸기 (대기 단계에서만)' : '대기(S0) 단계에서만 바꿀 수 있습니다';
    if (!editable) closeReceiptEdit();
    $('stat-total').textContent = stats.total;
    $('stat-human').textContent = stats.human;
    $('stat-nonhuman').textContent = stats.nonhuman;

    // 큐 카드
    $('cue-code').textContent = s.code;
    $('cue-name').textContent = s.name;
    $('cue-text').textContent = s.cue || '';
    $('cue-next').textContent = s.next_hint || '';
    const say = speechTextOf(s);
    const ttsOff = config.tts && config.tts.enabled === false;
    $('cue-say').classList.toggle('hidden', !say || ttsOff);
    $('cue-say-text').textContent = say ? '“' + say + '”' : '';
    $('cue-say-text').dataset.src = ''; // 음성 이름은 renderStatus가 다시 붙인다

    // 섬광을 쓰는 단계("flash": true)가 없으면 섬광 표시와 '섬광 끄기' 버튼을 숨긴다
    const flashStep = steps.find((x) => x.flash);
    const fl = $('cue-flash');
    if (!flashStep) {
      fl.textContent = '';
      fl.className = 'cue-flash hidden';
    } else if (!state.flash) {
      fl.textContent = '섬광 꺼짐 — ' + flashStep.name + '은 깜빡임 없이 표본 영상만 재생';
      fl.className = 'cue-flash off';
    } else if (state.flashDone) {
      fl.textContent = '섬광 실행됨 (이 관객 1회 완료)';
      fl.className = 'cue-flash';
    } else {
      fl.textContent = '섬광 켜짐 — ' + flashStep.name + ' 중 영상 ' + Number(config.flash_at).toFixed(2) + '초에 1회';
      fl.className = 'cue-flash';
    }

    // 버튼
    const isJ = s.code === 'J';
    const isMove = s.view === 'move';
    $('nums').classList.toggle('hidden', !isJ);
    $('btn-next').classList.toggle('hidden', isJ);
    $('btn-next').disabled = isMove;
    $('btn-next').innerHTML = isMove ? '검사 종료 — 판정 확인 후 면접 진행' : '다음 단계 <kbd>Space</kbd>';
    $('btn-rejudge').disabled = state.choice == null;
    const fb = $('btn-flash');
    fb.textContent = state.flash ? '섬광 끄기' : '섬광 꺼짐 (다시 켜기)';
    fb.classList.toggle('active', !state.flash);
    fb.classList.toggle('hidden', !flashStep);
    $('btn-reset').parentElement.classList.toggle('no-flash', !flashStep);
    renderResetButton();

    renderRecord(s);

    // 판정
    const v = $('verdict');
    v.classList.remove('human', 'nonhuman');
    $('v-answer').textContent = config.answer + '번';
    if (state.choice == null) {
      $('v-choice').textContent = '—';
      $('v-title').textContent = '판정 대기';
      $('v-line').textContent = '인간 판별 단계에서 번호를 입력하면 표시됩니다.';
    } else {
      const human = state.choice === Number(config.answer);
      const vd = human ? config.verdict.human : config.verdict.nonhuman;
      v.classList.add(human ? 'human' : 'nonhuman');
      $('v-choice').textContent = state.choice + '번';
      $('v-title').textContent = vd.title;
      $('v-line').textContent = '“' + vd.line + '”';
    }
    $('cue-verdict').classList.toggle('hidden', !(isMove && state.choice != null));

    tick();
  }

  function renderRecord(s) {
    [...$('rec-rows').children].forEach((row) => {
      const code = row.dataset.code;
      const val = state.record[code] || null;
      row.classList.toggle('now', code === s.code);
      row.classList.toggle('set', !!val);
      row.querySelectorAll('.rec-btn').forEach((b) => b.classList.toggle('on', b.dataset.val === val));
    });
    const memo = $('memo');
    if (document.activeElement !== memo && memo.value !== state.memo) memo.value = state.memo;

    // 이동(M) 단계: 큐 카드에 대본 ③을 완성해 보여 준다
    const isMove = s.view === 'move';
    const box = $('cue-script');
    const showScript = isMove && recTests().length > 0;
    box.classList.toggle('hidden', !showScript);
    $('cue-text').classList.toggle('hidden', showScript); // 이동 단계에서는 대본이 큐 문구를 대신한다
    $('cue-next').parentElement.classList.toggle('hidden', !s.next_hint);
    if (!isMove) return;
    const r = rec();
    const em = (text, cls) => { const e = document.createElement('em'); e.className = cls; e.textContent = text; return e; };
    const p = (cls) => { const e = document.createElement('p'); if (cls) e.className = cls; return e; };
    box.innerHTML = '';
    const title = p('script-title');
    title.textContent = r.script_title || '대본 ③ 행동 검사 결과 확인';
    box.appendChild(title);
    const intro = p();
    intro.textContent = r.script_intro || '';
    box.appendChild(intro);
    const lines = document.createElement('div');
    lines.className = 'script-lines';
    recTests().forEach((code) => {
      const val = state.record[code];
      const line = p();
      line.append(steps[idx[code]].name + '. ');
      if (val) line.append(em(val === 'yes' ? (r.yes || '반응 확인') : (r.no || '반응 없음'), val));
      else line.append(em('선택 안 함', 'unset'));
      line.append('.');
      lines.appendChild(line);
    });
    box.appendChild(lines);
    const res = overallResult();
    const outro = p();
    const parts = (r.script_outro || '{result}').split('{result}');
    outro.append(parts[0]);
    outro.append(res ? em(res === 'all' ? (r.all || '모두') : (r.some || '일부'), res === 'all' ? 'yes' : 'no')
      : em((r.all || '모두') + ' / ' + (r.some || '일부'), 'unset'));
    outro.append(parts.slice(1).join('{result}'));
    box.appendChild(outro);
  }

  function renderStatus() {
    if (!config) return;
    const connected = Date.now() - lastAudienceAt < 3500;
    const st = connected ? lastAudienceStatus : null;
    const link = $('link-pill');
    if (!connected) {
      link.textContent = '관객 화면 연결 안 됨';
      link.className = 'pill bad';
    } else if (st.fullscreen === false) {
      link.textContent = '관객 화면 연결됨 · 전체 화면 아님';
      link.className = 'pill warn';
    } else {
      link.textContent = '관객 화면 연결됨';
      link.className = 'pill ok';
    }

    const open = $('btn-open');
    open.textContent = connected ? '관객 화면 다시 열기' : '관객 화면 열기';
    open.classList.toggle('primary', !connected || st.fullscreen === false);

    const sp = $('screen-pill');
    let note = openNote;
    if (!note && screenDetails && screenDetails.screens.length < 2) {
      note = { text: "게스트 모니터 없음 — 케이블과 '확장' 모드 확인", level: 'bad' };
    }
    if (note) {
      sp.textContent = note.text;
      sp.className = 'pill ' + note.level;
    } else {
      sp.className = 'pill hidden';
    }

    const opCam = camOn();
    const audCam = st ? st.camera === 'on' : null;
    const cam = $('cam-pill');
    if (opCam && audCam !== false) {
      cam.textContent = '카메라 연결됨';
      cam.className = 'pill ok';
    } else if (st && st.camera === 'pending') {
      cam.textContent = '카메라 연결 중';
      cam.className = 'pill warn';
    } else {
      cam.textContent = opCam ? '관객 화면 CAMERA OFFLINE' : 'CAMERA OFFLINE';
      cam.className = 'pill bad';
    }

    $('audio-pill').classList.toggle('hidden', !(st && st.audio === 'blocked'));

    // 안내 음성
    const cur = step();
    const canSpeak = !!speechTextOf(cur) && !(config.tts && config.tts.enabled === false);
    const spk = $('btn-speak');
    const speakingNow = !!(st && st.speaking);
    spk.disabled = !canSpeak || !connected;
    spk.classList.toggle('speaking', speakingNow && canSpeak);
    const spkLabel = speakingNow && canSpeak ? '안내 재생 중' : '안내 다시 듣기';
    if (spk.dataset.label !== spkLabel) { // 누르는 도중 버튼 내용이 바뀌지 않도록 바뀔 때만 다시 쓴다
      spk.dataset.label = spkLabel;
      spk.innerHTML = spkLabel + ' <kbd>R</kbd>';
    }
    $('voice-pill').classList.toggle('hidden', !(st && canSpeak && st.voice === '없음'));
    const src = st && st.voice ? st.voice : '';
    const sayText = $('cue-say-text');
    if (canSpeak && sayText.dataset.src !== src) {
      sayText.dataset.src = src;
      sayText.innerHTML = '';
      sayText.append('“' + speechTextOf(cur) + '”');
      if (src) { const sm = document.createElement('small'); sm.textContent = src; sayText.appendChild(sm); }
    }
    $('loading-pill').classList.toggle('hidden', !(st && st.loading));

    const missing = new Set(localMissing);
    if (st && Array.isArray(st.missing)) st.missing.forEach((m) => missing.add(m));
    const alert = $('missing-alert');
    if (missing.size) {
      alert.textContent = '파일 없음 (' + missing.size + '개): ' + [...missing].sort().join(', ');
      alert.classList.remove('hidden');
    } else {
      alert.classList.add('hidden');
    }
  }

  init();
})();
