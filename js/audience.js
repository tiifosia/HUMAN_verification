/* 관객 화면. 스스로 넘어가지 않고 운영자 화면이 보낸 상태를 그리기만 한다.
 * ?preview=1 로 열면 운영자 화면 안의 미리보기 모드(소리·보고 없음, 운영자 카메라 사용).
 */
(function () {
  'use strict';

  const ROLE = new URLSearchParams(location.search).has('preview') ? 'preview' : 'audience';
  const $ = (id) => document.getElementById(id);

  let config = null;
  let channel = null;
  let steps = [];
  const byCode = {};

  // 상태
  let currentCode = null;
  let receipt = '';
  let flashEnabled = true;
  let flashDone = false;
  let gotFirstState = false;

  // 영상: 단계 코드 → [video × 5]
  const sets = {};
  const videoState = new Map(); // video → 'loading' | 'ready' | 'missing'
  let activeSet = null;
  let playToken = 0;
  let syncRaf = 0;

  // 카메라
  let camStream = null;
  let camState = 'pending'; // pending | on | offline

  // 소리
  let beepAudio = null;
  let audioState = 'unknown'; // unknown | ok | blocked

  // 접속 애니메이션
  let issueTimers = [];
  let issueDone = false;

  /* ---------- 시작 ---------- */

  async function init() {
    if (ROLE === 'preview') document.body.classList.add('preview');
    fitStage();
    window.addEventListener('resize', fitStage);

    try {
      config = await HV.loadConfig();
    } catch (err) {
      document.querySelector('.instruction').textContent = err.message;
      return;
    }
    steps = config.steps;
    steps.forEach((s) => { byCode[s.code] = s; });

    fillTexts();
    buildGrid();
    setupAudio();
    setupVoice();
    startCamera();

    channel = HV.createChannel(onMessage);
    channel.send('hello', { role: ROLE });

    if (ROLE === 'audience') {
      setInterval(sendStatus, 1000);
      sendStatus();
      navigator.mediaDevices && navigator.mediaDevices.addEventListener &&
        navigator.mediaDevices.addEventListener('devicechange', () => { if (camState !== 'on') startCamera(); });
    } else {
      setInterval(syncPreviewCamera, 1000);
    }

    // 상태를 아직 못 받았으면 대기 화면을 보여 둔다
    renderStep('S0');
  }

  function fitStage() {
    const stage = $('stage');
    const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    const x = (window.innerWidth - 1920 * scale) / 2;
    const y = (window.innerHeight - 1080 * scale) / 2;
    stage.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
  }

  function fillTexts() {
    document.querySelectorAll('[data-text]').forEach((el) => {
      const key = el.getAttribute('data-text');
      if (config.texts[key] != null) el.textContent = config.texts[key];
    });
    document.title = config.texts.system_name;
  }

  /* ---------- 격자와 영상 ---------- */

  function buildGrid() {
    const grid = $('grid');
    const cells = [];
    for (let n = 1; n <= 5; n++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.n = String(n);
      const num = document.createElement('div');
      num.className = 'num';
      num.textContent = String(n);
      cell.appendChild(num);
      grid.appendChild(cell);
      cells.push(cell);
    }

    // 여섯 번째 칸: LIVE (웹캠)
    const live = document.createElement('div');
    live.className = 'cell live cam-off';
    live.id = 'live-cell';
    const lv = document.createElement('video');
    lv.id = 'live-video';
    lv.muted = true;
    lv.autoplay = true;
    lv.playsInline = true;
    live.appendChild(lv);
    const off = document.createElement('div');
    off.className = 'offline';
    off.textContent = config.texts.camera_offline;
    live.appendChild(off);
    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.textContent = config.texts.live_label;
    live.appendChild(tag);
    grid.appendChild(live);

    // 단계마다 다섯 칸의 <video>를 미리 만들어 모두 불러 둔다
    steps.filter((s) => s.view === 'grid').forEach((step) => {
      const files = HV.videoFiles(config, step);
      sets[step.code] = files.map((src, i) => {
        const v = document.createElement('video');
        v.muted = true;
        v.defaultMuted = true;
        v.playsInline = true;
        v.loop = true;
        v.preload = 'auto';
        v.setAttribute('muted', '');
        v.setAttribute('playsinline', '');
        v.dataset.file = src.split('/').pop();
        videoState.set(v, 'loading');
        v.addEventListener('canplaythrough', () => { if (videoState.get(v) !== 'missing') videoState.set(v, 'ready'); });
        v.addEventListener('error', () => { videoState.set(v, 'missing'); });
        v.src = src;
        cells[i].insertBefore(v, cells[i].firstChild);
        v.load();
        return v;
      });
    });
  }

  function isReady(v) {
    const s = videoState.get(v);
    if (s === 'missing') return false;
    if (s === 'ready') return true;
    if (v.readyState >= 4) { videoState.set(v, 'ready'); return true; }
    return false;
  }

  function stopAll() {
    playToken++;
    cancelAnimationFrame(syncRaf);
    syncRaf = 0;
    Object.values(sets).forEach((set) => set.forEach((v) => v.pause()));
  }

  function showSet(code) {
    Object.entries(sets).forEach(([c, set]) => {
      set.forEach((v) => v.classList.toggle('active', c === code));
    });
    activeSet = sets[code] || null;
  }

  function waitFor(cond, token) {
    return new Promise((resolve) => {
      const tick = () => {
        if (token !== playToken) return resolve(false);
        if (cond()) return resolve(true);
        setTimeout(tick, 100);
      };
      tick();
    });
  }

  function seekAll(set, t) {
    return Promise.all(set.map((v) => new Promise((resolve) => {
      if (Math.abs(v.currentTime - t) < 0.001 && !v.seeking) return resolve();
      const done = () => { v.removeEventListener('seeked', done); resolve(); };
      v.addEventListener('seeked', done);
      setTimeout(done, 1500);
      v.currentTime = t;
    })));
  }

  async function playSet(code) {
    const set = sets[code];
    if (!set) return;
    const token = playToken;
    const view = $('view-grid');

    // 다섯 개가 모두 준비될 때까지 재생하지 않는다
    if (!set.every(isReady)) {
      view.classList.add('is-loading');
      const ok = await waitFor(() => set.every(isReady), token);
      if (!ok) return;
    }
    view.classList.remove('is-loading');

    set.forEach((v) => v.pause());
    await seekAll(set, 0);
    if (token !== playToken) return;

    // 같은 순간에 play()
    await Promise.all(set.map((v) => v.play().catch(() => {})));
    if (token !== playToken) return;

    startSyncLoop(code, set, token);
  }

  function startSyncLoop(code, set, token) {
    const step = byCode[code];
    const master = set[0];
    const tol = config.sync_tolerance || 0.1;
    let lastT = master.currentTime;

    const loop = () => {
      if (token !== playToken) return;
      const dur = master.duration || config.clip_seconds || 6;
      const mt = master.currentTime;

      // 첫 칸 기준으로 0.1초 이상 벌어지면 맞춘다 (반복 경계는 감안)
      for (let i = 1; i < set.length; i++) {
        const v = set[i];
        if (v.seeking) continue;
        let d = v.currentTime - mt;
        if (d > dur / 2) d -= dur;
        if (d < -dur / 2) d += dur;
        if (Math.abs(d) > tol) v.currentTime = mt;
        if (v.paused && !master.paused) v.play().catch(() => {});
      }
      if (master.paused) master.play().catch(() => {});

      // 섬광: 첫 칸의 currentTime이 flash_at을 넘는 순간 한 번
      if (step.flash && flashEnabled && !flashDone) {
        const at = config.flash_at;
        const crossed = (lastT < at && mt >= at) || (mt < lastT && mt >= at); // 반복으로 되감긴 경우 포함
        if (crossed) runFlash();
      }
      lastT = mt;
      syncRaf = requestAnimationFrame(loop);
    };
    syncRaf = requestAnimationFrame(loop);
  }

  /* ---------- 섬광 ---------- */

  function runFlash() {
    flashDone = true;
    if (ROLE === 'audience') channel.send('flashed', { receipt });
    // 흰색 → 검은색 → 흰색 → 원래 화면. 각 화면 0.17초 이상, 1초에 3번 이하.
    const ms = Math.max(170, config.flash_ms || 300);
    const el = $('flash');
    el.className = 'white';
    setTimeout(() => { el.className = 'black'; }, ms);
    setTimeout(() => { el.className = 'white'; }, ms * 2);
    setTimeout(() => { el.className = ''; }, ms * 3);
  }

  /* ---------- 단계 그리기 ---------- */

  function setInstruction(text) {
    const el = $('instruction');
    el.innerHTML = '';
    if (!text) return;
    const span = document.createElement('span');
    span.className = 'fade';
    span.textContent = text;
    el.appendChild(span);
  }

  function setReceiptVisible(show) {
    $('receipt').textContent = show && receipt ? receipt : config.texts.receipt_empty;
  }

  function clearIssue() {
    issueTimers.forEach(clearTimeout);
    issueTimers = [];
  }

  // announce: 운영자가 방금 단계를 넘긴 경우에만 true (새로 열린 창의 복원 때는 말하지 않음)
  function renderStep(code, announce) {
    const step = byCode[code];
    if (!step) return;
    currentCode = code;

    clearIssue();
    stopAll();
    stopSpeech();

    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const grid = $('view-grid');
    grid.classList.remove('moved', 'is-loading');
    $('grid').classList.toggle('numbers', !!step.show_numbers);
    $('step-label').textContent = step.step_label || '';

    if (step.view === 'idle') {
      $('view-idle').classList.add('active');
      setInstruction('');
      setReceiptVisible(false);
    } else if (step.view === 'connect') {
      $('view-connect').classList.add('active');
      runIssue(step, announce); // 접수번호 발급이 끝나고 지시문이 뜰 때 말한다
    } else if (step.view === 'grid') {
      grid.classList.add('active');
      setInstruction(step.instruction);
      setReceiptVisible(true);
      showSet(code);
      playSet(code);
      if (announce) scheduleSpeak(code);
    } else if (step.view === 'move') {
      grid.classList.add('active', 'moved');
      // 마지막 격자 단계(인간 판별) 영상을 멈춘 채 흐리게
      const lastGrid = steps.slice(0, steps.indexOf(step)).filter((s) => s.view === 'grid').pop();
      if (lastGrid) {
        showSet(lastGrid.code);
        $('grid').classList.toggle('numbers', !!lastGrid.show_numbers);
      }
      $('move-msg').textContent = step.instruction;
      setInstruction('');
      setReceiptVisible(true);
      if (announce) scheduleSpeak(code);
    }
  }

  function runIssue(step, announce) {
    issueDone = false;
    setReceiptVisible(false);
    setInstruction('');
    const label = $('issue-label');
    const fill = $('issue-fill');
    const num = $('issue-number');
    label.textContent = config.texts.issuing;
    num.textContent = '';
    fill.style.transition = 'none';
    fill.style.width = '0';
    void fill.offsetWidth;
    fill.style.transition = 'width 1.6s linear';
    fill.style.width = '100%';

    const t = (fn, ms) => issueTimers.push(setTimeout(fn, ms));
    const chars = receipt.split('');
    t(() => { label.textContent = config.texts.receipt_label; }, 1700);
    chars.forEach((_, i) => {
      t(() => { num.textContent = chars.slice(0, i + 1).join(''); }, 1800 + i * 90);
    });
    t(() => {
      issueDone = true;
      setReceiptVisible(true);
      setInstruction(step.instruction);
      if (announce) speak(step.code);
    }, 1900 + chars.length * 90);
  }

  /* ---------- 메시지 ---------- */

  function onMessage(msg) {
    if (msg.type === 'state') applyState(msg);
    else if (msg.type === 'camera-retry' && ROLE === 'audience') startCamera();
    else if (msg.type === 'speak' && ROLE === 'audience' && (!msg.step || msg.step === currentCode)) speak(currentCode); // 안내 다시 듣기
    else if (msg.type === 'close-audience' && ROLE === 'audience') window.close(); // 운영자가 '관객 화면 다시 열기'를 누름
  }

  function applyState(s) {
    const prevReceipt = receipt;
    receipt = s.receipt || '';
    flashEnabled = !!s.flash;
    flashDone = !!s.flashDone;

    if (s.step !== currentCode || !gotFirstState) {
      const changed = gotFirstState && s.step !== currentCode;
      gotFirstState = true;
      if (changed && s.step !== 'S0') beep();
      renderStep(s.step, changed);
    } else if (prevReceipt !== receipt) {
      // 같은 단계에서 접수번호만 바뀐 경우 (예: 처음부터)
      const step = byCode[currentCode];
      if (step && step.view === 'connect') renderStep(currentCode);
      else setReceiptVisible(step && step.view !== 'idle');
    }
  }

  function sendStatus() {
    if (!channel) return;
    const missing = [];
    videoState.forEach((st, v) => { if (st === 'missing') missing.push(v.dataset.file); });
    const step = byCode[currentCode];
    const loading = !!(step && step.view === 'grid' && activeSet && !activeSet.every(isReady));
    channel.send('status', {
      role: ROLE,
      step: currentCode,
      loading,
      missing,
      camera: camState,
      audio: audioState,
      fullscreen: isFullscreen(),
      speaking,
      voice: voiceSource(currentCode),
      videoTime: activeSet && activeSet[0] ? activeSet[0].currentTime : null,
    });
  }

  function isFullscreen() {
    return !!document.fullscreenElement ||
      (Math.abs(window.innerWidth - screen.width) <= 2 && Math.abs(window.innerHeight - screen.height) <= 2);
  }

  /* ---------- 웹캠 (화면에만 표시, 녹화·저장·전송 없음) ---------- */

  function setCamState(state) {
    camState = state;
    const cell = $('live-cell');
    if (cell) cell.classList.toggle('cam-off', state !== 'on');
  }

  async function startCamera() {
    if (ROLE === 'preview') { syncPreviewCamera(); return; }
    if (camStream) camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
    setCamState('pending');
    try {
      const stream = await HV.openCamera(config);
      camStream = stream;
      const v = $('live-video');
      v.srcObject = stream;
      v.play().catch(() => {});
      stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => setCamState('offline')));
      setCamState('on');
    } catch (err) {
      setCamState('offline');
    }
  }

  // 미리보기는 같은 주소의 운영자 창이 연 카메라를 그대로 쓴다 (카메라를 또 열지 않음)
  function syncPreviewCamera() {
    let stream = null;
    try { stream = window.parent && window.parent.HVOperatorCamera; } catch (e) { stream = null; }
    const v = $('live-video');
    if (!v) return;
    const live = stream && stream.getVideoTracks().some((t) => t.readyState === 'live');
    if (live) {
      if (v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}); }
      setCamState('on');
    } else {
      if (v.srcObject) v.srcObject = null;
      setCamState('offline');
    }
  }

  /* ---------- 안내 음성 (TTS) ----------
   * 단계가 바뀌면 비프음 뒤에 지시문을 읽는다. 운영자의 '안내 다시 듣기'로 다시 읽는다.
   * assets/voice/{단계 코드}.mp3 (또는 .wav) 파일이 있으면 그 파일을, 없으면 크롬 내장 한국어 음성을 쓴다.
   */

  const voiceFiles = {};   // 단계 코드 → <audio>
  let ttsVoice = null;     // 고른 크롬 음성
  let utterance = null;    // 크롬이 말하는 도중 사라지지 않도록 잡아 둔다
  let speaking = false;
  let speakTimer = 0;

  function tts() { return config.tts || {}; }
  function ttsOn() { return ROLE === 'audience' && tts().enabled !== false; }
  function speechText(step) {
    if (!step) return '';
    return (step.speech != null ? step.speech : step.instruction) || '';
  }

  function setupVoice() {
    if (!ttsOn()) return;
    const dir = tts().voice_dir || 'assets/voice/';
    console.info('[HV] 안내 음성 파일(' + dir + '{단계}.mp3/.wav)을 찾습니다. 404는 그 파일이 없다는 뜻이며, 그 단계는 크롬 음성으로 읽습니다.');
    steps.filter((st) => speechText(st)).forEach(async (st) => {
      for (const ext of ['mp3', 'wav']) {
        const src = dir + st.code + '.' + ext;
        try {
          const res = await fetch(src, { method: 'HEAD', cache: 'no-store' });
          if (!res.ok) continue;
          const a = new Audio(src);
          a.preload = 'auto';
          a.addEventListener('ended', () => setSpeaking(false));
          a.addEventListener('pause', () => setSpeaking(false));
          voiceFiles[st.code] = a;
          return;
        } catch (e) { /* 파일 없음: 크롬 음성 사용 */ }
      }
    });
    if ('speechSynthesis' in window) {
      pickVoice();
      speechSynthesis.addEventListener('voiceschanged', pickVoice);
    }
    window.addEventListener('pagehide', stopSpeech);
  }

  // config.tts.voice 에 이름 일부(예: "Yuna")를 적으면 그 음성. 비우면 한국어 음성 중 인터넷이 필요 없는 것 먼저
  function pickVoice() {
    const all = speechSynthesis.getVoices();
    const lang = (tts().lang || 'ko-KR').toLowerCase();
    const want = (tts().voice || '').trim().toLowerCase();
    const ko = all.filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(lang.slice(0, 2)));
    ttsVoice = (want && all.find((v) => v.name.toLowerCase().includes(want))) ||
      ko.find((v) => v.localService) || ko[0] || null;
  }

  function voiceSource(code) {
    const step = byCode[code];
    if (!ttsOn() || !speechText(step)) return null;
    if (voiceFiles[code]) return '음성 파일';
    if (!('speechSynthesis' in window)) return '없음';
    return ttsVoice ? ttsVoice.name : '없음';
  }

  function setSpeaking(v) {
    if (speaking === v) return;
    speaking = v;
    sendStatus();
  }

  function stopSpeech() {
    clearTimeout(speakTimer);
    Object.values(voiceFiles).forEach((a) => { if (!a.paused) a.pause(); });
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    utterance = null;
    setSpeaking(false);
  }

  function scheduleSpeak(code) {
    clearTimeout(speakTimer);
    speakTimer = setTimeout(() => speak(code), tts().delay_ms == null ? 500 : tts().delay_ms);
  }

  function speak(code) {
    if (!ttsOn()) return;
    const text = speechText(byCode[code]);
    stopSpeech();
    if (!text) return;
    const volume = Math.min(1, Math.max(0, tts().volume == null ? 1 : tts().volume));

    const file = voiceFiles[code];
    if (file) {
      file.currentTime = 0;
      file.volume = volume;
      file.play().then(() => setSpeaking(true)).catch(() => { audioState = 'blocked'; setSpeaking(false); });
      return;
    }
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = tts().lang || 'ko-KR';
    if (ttsVoice) u.voice = ttsVoice;
    u.rate = tts().rate || 1;
    u.pitch = tts().pitch || 1;
    u.volume = volume;
    u.onstart = () => setSpeaking(true);
    u.onend = () => { if (utterance === u) setSpeaking(false); };
    u.onerror = (e) => {
      if (e.error === 'not-allowed') audioState = 'blocked';
      if (utterance === u) setSpeaking(false);
    };
    utterance = u;
    // 크롬은 cancel() 직후의 speak()를 가끔 버리므로 잠깐 띄운다
    setTimeout(() => {
      if (utterance !== u) return;
      speechSynthesis.resume();
      speechSynthesis.speak(u);
    }, 80);
  }

  /* ---------- 비프음 ---------- */

  function setupAudio() {
    if (ROLE !== 'audience') return;
    beepAudio = new Audio(config.beep);
    beepAudio.preload = 'auto';
    beepAudio.volume = 0;
    // 크롬 자동재생 정책 확인: 무음으로 한 번 재생해 본다
    beepAudio.play().then(() => {
      beepAudio.pause();
      beepAudio.currentTime = 0;
      audioState = 'ok';
    }).catch(() => { audioState = 'blocked'; });

    // 차단된 경우, 관객 화면을 한 번 클릭하면 풀린다
    const unlock = () => {
      if (audioState === 'ok') return;
      beepAudio.volume = 0;
      beepAudio.play().then(() => {
        beepAudio.pause();
        beepAudio.currentTime = 0;
        audioState = 'ok';
      }).catch(() => {});
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  function beep() {
    if (!beepAudio) return;
    beepAudio.volume = Math.min(1, Math.max(0, config.beep_volume == null ? 0.6 : config.beep_volume));
    beepAudio.currentTime = 0;
    beepAudio.play().then(() => { audioState = 'ok'; }).catch(() => { audioState = 'blocked'; });
  }

  init();
})();
