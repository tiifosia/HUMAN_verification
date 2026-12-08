/* 두 화면 사이 메시지 (BroadcastChannel 'hv') 와 공통 도우미.
 *
 * 메시지
 *   state         운영자 → 관객   { step, receipt, flash, flashDone, rev }
 *   hello         관객 → 운영자   새로 열렸으니 현재 상태를 다시 보내 달라는 요청
 *   status        관객 → 운영자   1초마다: 준비 여부, 빠진 파일, 카메라, 소리 상태
 *   flashed       관객 → 운영자   섬광을 실행했음 (관객당 1회 기록용)
 *   camera-retry  운영자 → 관객   카메라 다시 연결
 *   close-audience 운영자 → 관객  관객 화면 창을 닫음 ('관객 화면 다시 열기' 직전)
 *   speak         운영자 → 관객   지금 단계의 안내 음성을 다시 재생 ('안내 다시 듣기')
 *
 * 관객이 고른 번호와 판정은 운영자 화면 안에만 두고 여기로 보내지 않는다.
 */
(function () {
  'use strict';

  const CHANNEL_NAME = 'hv';

  function createChannel(onMessage) {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.onmessage = (e) => {
      if (e.data && typeof e.data.type === 'string') onMessage(e.data);
    };
    return {
      send(type, payload) {
        ch.postMessage(Object.assign({ type }, payload || {}));
      },
    };
  }

  async function loadConfig() {
    const res = await fetch('config.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('config.json을 불러오지 못했습니다 (' + res.status + ')');
    return res.json();
  }

  function videoFiles(config, step) {
    if (!step || !step.video) return [];
    const files = [];
    for (let n = 1; n <= 5; n++) files.push(config.video_dir + step.video + '_' + n + '.mp4');
    return files;
  }

  function todayKey(d) {
    d = d || new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + mm + '-' + dd;
  }

  function formatReceipt(config, seq, d) {
    d = d || new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const prefix = (config.receipt && config.receipt.prefix) || 'HV';
    return prefix + '-' + mm + dd + '-' + String(seq).padStart(2, '0');
  }

  const CAMERA_CONSTRAINTS = { video: { width: 1280, height: 720 }, audio: false };

  // 웹캠을 연다. config.camera_label 에 이름 일부(예: "USB", "C920")를 적으면
  // 노트북 내장 카메라 대신 그 이름이 들어간 카메라를 고른다. 소리는 받지 않는다.
  async function openCamera(config) {
    let stream = await navigator.mediaDevices.getUserMedia(CAMERA_CONSTRAINTS);
    const want = (config.camera_label || '').trim().toLowerCase();
    if (!want) return stream;
    const devices = await navigator.mediaDevices.enumerateDevices();
    const match = devices.find((d) => d.kind === 'videoinput' && d.label.toLowerCase().includes(want));
    const current = stream.getVideoTracks()[0];
    const currentId = current && current.getSettings().deviceId;
    if (match && match.deviceId !== currentId) {
      stream.getTracks().forEach((t) => t.stop());
      stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: match.deviceId }, width: 1280, height: 720 },
        audio: false,
      });
    }
    return stream;
  }

  window.HV = { createChannel, loadConfig, videoFiles, todayKey, formatReceipt, openCamera };
})();
