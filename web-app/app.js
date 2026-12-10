(() => {
  'use strict';

  const STORAGE_KEYS = {
    url: 'ean_scanner_supabase_url',
    key: 'ean_scanner_supabase_key',
    countDupes: 'ean_scanner_count_dupes',
    autoCopy: 'ean_scanner_auto_copy'
  };

  const el = (id) => document.getElementById(id);

  const state = {
    activeTab: 'pc',
    pcRoomId: null,
    pcKey: null,
    pcScans: [],
    pcLastCode: null,
    pcClient: new window.ScannerRealtime.RealtimeRoomClient(),
    phoneRoomId: null,
    phoneKey: null,
    phoneConnected: false,
    phoneScans: [],
    phoneLastCode: null,
    phoneClient: new window.ScannerRealtime.RealtimeRoomClient(),
    camera: null,
    toastTimer: null
  };

  function getSavedConfig() {
    const def = window.SCANNER_DEFAULT_CONFIG || { supabaseUrl: '', supabaseAnonKey: '' };
    const defUrl = (def.supabaseUrl || '').trim();
    const defKey = (def.supabaseAnonKey || '').trim();
    if (defUrl && defKey) {
      return {
        supabaseUrl: defUrl,
        supabaseAnonKey: defKey,
        fromDefault: true,
        locked: true
      };
    }
    const storedUrl = (localStorage.getItem(STORAGE_KEYS.url) || '').trim();
    const storedKey = (localStorage.getItem(STORAGE_KEYS.key) || '').trim();
    return {
      supabaseUrl: storedUrl,
      supabaseAnonKey: storedKey,
      fromDefault: false,
      locked: false
    };
  }

  function hasSupabaseConfig() {
    const cfg = getSavedConfig();
    return Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey);
  }

  function saveSupabaseConfig(url, key) {
    localStorage.setItem(STORAGE_KEYS.url, (url || '').trim());
    localStorage.setItem(STORAGE_KEYS.key, (key || '').trim());
  }

  function clearSupabaseConfig() {
    localStorage.removeItem(STORAGE_KEYS.url);
    localStorage.removeItem(STORAGE_KEYS.key);
  }

  function showToast(message) {
    const toastEl = el('toast');
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 2800);
  }

  async function copyText(text) {
    if (!text) return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_e) {
        // Fallback below
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_e) {
      return false;
    }
  }

  function setGlobalPill(text, kind) {
    const pill = el('globalStatusPill');
    pill.textContent = text;
    pill.className = `status-pill status-${kind}`;
  }

  // ==================== TABS ====================

  function switchTab(tab) {
    state.activeTab = tab;
    const isPc = tab === 'pc';

    el('tabPc').classList.toggle('active', isPc);
    el('tabPc').setAttribute('aria-selected', String(isPc));
    el('tabPhone').classList.toggle('active', !isPc);
    el('tabPhone').setAttribute('aria-selected', String(!isPc));

    el('viewPc').classList.toggle('active', isPc);
    el('viewPhone').classList.toggle('active', !isPc);

    if (isPc) {
      if (state.camera && state.camera.isRunning()) {
        state.camera.stop();
      }
    }
  }

  // ==================== PC RECEIVER ====================

  function renderQrCode(urlText) {
    const container = el('qrContainer');
    container.innerHTML = '';
    if (typeof window.qrcode !== 'function') {
      container.textContent = 'QR-Fehler';
      return;
    }
    const qr = window.qrcode(0, 'M');
    qr.addData(urlText);
    qr.make();
    container.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }

  function getBasePageUrl() {
    const u = new URL(window.location.href);
    u.search = '';
    u.hash = '';
    return u.toString();
  }

  function refreshPcPairingQr() {
    if (!state.pcRoomId || !state.pcKey) return;
    const cfg = getSavedConfig();
    const embedConfig =
      cfg.fromDefault || cfg.locked
        ? null
        : { supabaseUrl: cfg.supabaseUrl, supabaseAnonKey: cfg.supabaseAnonKey };
    const pairingUrl = window.ScannerCrypto.buildPairingUrl(
      getBasePageUrl(),
      state.pcRoomId,
      state.pcKey,
      embedConfig
    );
    renderQrCode(pairingUrl);
    el('pcRoomBadge').textContent = `Raum: ${state.pcRoomId}`;
    el('pcRoomCodeLarge').textContent = state.pcRoomId.replace('-', ' ');
  }

  async function startPcReceiverRoom(createNewRoom) {
    const configured = hasSupabaseConfig();
    el('pcSetupBanner').classList.toggle('hidden', configured);
    el('pcPairingCard').classList.toggle('hidden', !configured);

    if (!configured) {
      await state.pcClient.disconnect();
      setGlobalPill('Supabase einrichten', 'warn');
      return;
    }

    if (createNewRoom || !state.pcRoomId || !state.pcKey) {
      state.pcRoomId = window.ScannerCrypto.generateRoomId();
      state.pcKey = window.ScannerCrypto.generateKeyBase64Url();
    }
    refreshPcPairingQr();

    const cfg = getSavedConfig();
    const peerEl = el('pcPeerStatus');
    peerEl.textContent = 'Verbinde mit Supabase…';
    peerEl.classList.remove('connected');

    try {
      await state.pcClient.connect({
        supabaseUrl: cfg.supabaseUrl,
        supabaseAnonKey: cfg.supabaseAnonKey,
        roomId: state.pcRoomId,
        encryptionKey: state.pcKey,
        role: 'pc',
        onStatusChange: (status, errMsg) => {
          if (status === 'connected') {
            peerEl.textContent = 'Bereit – warte auf Handy…';
            peerEl.classList.remove('connected');
            setGlobalPill(`Raum ${state.pcRoomId}`, 'ok');
          } else if (status === 'error') {
            peerEl.textContent = errMsg || 'Verbindungsfehler zu Supabase';
            peerEl.classList.remove('connected');
            setGlobalPill('Verbindungsfehler', 'warn');
          }
        },
        onPresenceChange: ({ phones }) => {
          if (phones > 0) {
            peerEl.textContent =
              phones === 1
                ? 'Verbunden mit 1 Handy – bereit zum Scannen!'
                : `Verbunden mit ${phones} Handys – bereit!`;
            peerEl.classList.add('connected');
          } else if (state.pcClient.isConnected) {
            peerEl.textContent = 'Bereit – warte auf Handy…';
            peerEl.classList.remove('connected');
          }
        },
        onScanReceived: (data) => {
          handlePcIncomingScan(data);
        }
      });
    } catch (err) {
      peerEl.textContent = (err && err.message) || 'Supabase-Fehler';
      setGlobalPill('Fehler', 'warn');
    }
  }

  async function handlePcIncomingScan(data) {
    const code = String(data.code || '').trim();
    if (!code) return;
    const format = data.format || 'barcode';
    const ts = data.ts || Date.now();

    state.pcLastCode = code;
    const latestEl = el('pcLatestCode');
    latestEl.textContent = code;
    latestEl.classList.remove('empty');

    const fmtBadge = el('pcLatestFormat');
    fmtBadge.textContent = window.ScannerValidator.formatLabel(format);
    fmtBadge.classList.remove('hidden');
    el('btnPcCopyLatest').disabled = false;

    const autoCopy = el('chkPcAutoCopy').checked;
    if (autoCopy) {
      const ok = await copyText(code);
      el('pcLatestHint').textContent = ok
        ? 'Automatisch in die Zwischenablage kopiert (Strg+V zum Einfügen).'
        : 'Empfangen – klicke auf "Code kopieren", um ihn zu übernehmen.';
    } else {
      el('pcLatestHint').textContent = 'Code vom Handy empfangen.';
    }

    const countDuplicates = el('chkPcCountDuplicates').checked;
    if (countDuplicates) {
      const existingIdx = state.pcScans.findIndex((item) => item.code === code);
      if (existingIdx >= 0) {
        const item = state.pcScans.splice(existingIdx, 1)[0];
        item.count = (item.count || 1) + 1;
        item.ts = ts;
        state.pcScans.unshift(item);
      } else {
        state.pcScans.unshift({ code, format, ts, count: 1 });
      }
    } else {
      state.pcScans.unshift({ code, format, ts, count: 1 });
    }

    renderScanList(state.pcScans, 'pcScanList', 'pcListCount', 'btnPcExportCsv', 'btnPcClearList');
    showToast(`Empfangen: ${code}`);
  }

  // ==================== PHONE SCANNER ====================

  function updatePhoneConnectionBanner(connected, text, isError) {
    const dot = el('phoneConnDot');
    const title = el('phoneConnTitle');
    const sub = el('phoneConnSub');
    const disconnectBtn = el('btnPhoneDisconnect');
    const testBtn = el('btnPhoneTestSend');
    const resendBtn = el('btnPhoneResend');

    if (connected) {
      dot.className = 'dot dot-ok';
      title.textContent = `Verbunden mit PC (Raum ${state.phoneRoomId})`;
      sub.textContent = text || 'Jeder Scan wird jetzt sofort verschlüsselt an deinen PC gesendet.';
      disconnectBtn.classList.remove('hidden');
      testBtn.classList.remove('hidden');
      resendBtn.classList.remove('hidden');
      setGlobalPill(`Verbunden (${state.phoneRoomId})`, 'ok');
    } else if (isError) {
      dot.className = 'dot dot-warn';
      title.textContent = 'Verbindung unterbrochen';
      sub.textContent = text || 'Bitte erneut verbinden oder QR-Code am PC scannen.';
      disconnectBtn.classList.remove('hidden');
      testBtn.classList.add('hidden');
      resendBtn.classList.add('hidden');
      setGlobalPill('Verbindungsfehler', 'warn');
    } else {
      dot.className = 'dot dot-neutral';
      title.textContent = 'Lokaler Modus';
      sub.textContent =
        text || 'Halte die Kamera auf den QR-Code am PC, um Scans direkt dorthin zu senden.';
      disconnectBtn.classList.add('hidden');
      testBtn.classList.add('hidden');
      resendBtn.classList.add('hidden');
      if (!hasSupabaseConfig()) {
        setGlobalPill('Lokal bereit', 'neutral');
      }
    }
  }

  async function connectPhoneToRoom(pairing) {
    if (!pairing || !pairing.roomId) return;

    if (pairing.supabaseUrl && pairing.supabaseAnonKey) {
      saveSupabaseConfig(pairing.supabaseUrl, pairing.supabaseAnonKey);
    }

    if (!hasSupabaseConfig()) {
      showToast('Bitte zuerst Supabase in den Einstellungen eintragen.');
      openSettingsModal();
      return;
    }

    state.phoneRoomId = pairing.roomId;
    state.phoneKey = pairing.key;
    state.phoneConnected = false;
    updatePhoneConnectionBanner(false, `Verbinde mit Raum ${pairing.roomId}…`, false);

    const cfg = getSavedConfig();
    try {
      await state.phoneClient.connect({
        supabaseUrl: cfg.supabaseUrl,
        supabaseAnonKey: cfg.supabaseAnonKey,
        roomId: state.phoneRoomId,
        encryptionKey: state.phoneKey,
        role: 'phone',
        onStatusChange: (status, errMsg) => {
          if (status === 'connected') {
            state.phoneConnected = true;
            updatePhoneConnectionBanner(true, null, false);
            showToast(`Mit PC verbunden (${state.phoneRoomId})`);
          } else if (status === 'error') {
            state.phoneConnected = false;
            updatePhoneConnectionBanner(false, errMsg || 'Verbindungsfehler', true);
          } else if (status === 'closed') {
            state.phoneConnected = false;
            updatePhoneConnectionBanner(false, null, false);
          }
        },
        onPresenceChange: ({ pcs }) => {
          if (state.phoneConnected) {
            const subText =
              pcs > 0
                ? 'PC ist online – jeder Scan erscheint sofort auf dem Bildschirm.'
                : 'Raum aktiv – warte darauf, dass das PC-Fenster offen ist.';
            updatePhoneConnectionBanner(true, subText, false);
          }
        },
        onScanReceived: () => {}
      });
    } catch (err) {
      updatePhoneConnectionBanner(false, (err && err.message) || 'Verbindungsfehler', true);
    }
  }

  async function disconnectPhoneRoom() {
    await state.phoneClient.disconnect();
    state.phoneRoomId = null;
    state.phoneKey = null;
    state.phoneConnected = false;
    updatePhoneConnectionBanner(false, null, false);
  }

  async function sendPhoneScanToPc(code, format) {
    if (!state.phoneConnected || !state.phoneClient.isConnected) {
      return false;
    }
    try {
      return await state.phoneClient.sendScan({
        code,
        format,
        ts: Date.now()
      });
    } catch (_e) {
      return false;
    }
  }

  async function handlePhoneBarcode(code, format) {
    // Check if scanned QR code is a pairing link for a PC room
    if (format === 'qr_code') {
      const pairing = window.ScannerCrypto.parsePairingUrl(code);
      if (pairing) {
        await connectPhoneToRoom(pairing);
        return;
      }
    }

    state.phoneLastCode = code;
    const latestEl = el('phoneLatestCode');
    latestEl.textContent = code;
    latestEl.classList.remove('empty');

    const fmtBadge = el('phoneLatestFormat');
    fmtBadge.textContent = window.ScannerValidator.formatLabel(format);
    fmtBadge.classList.remove('hidden');

    el('btnPhoneCopyLatest').disabled = false;
    el('btnPhoneResend').disabled = false;

    state.phoneScans.unshift({
      code,
      format,
      ts: Date.now(),
      count: 1
    });
    renderScanList(
      state.phoneScans,
      'phoneScanList',
      'phoneListCount',
      'btnPhoneExportCsv',
      'btnPhoneClearList'
    );

    if (state.phoneConnected) {
      el('phoneLatestStatus').textContent = 'Sende an PC…';
      const sent = await sendPhoneScanToPc(code, format);
      el('phoneLatestStatus').textContent = sent
        ? `An PC gesendet (${state.phoneRoomId})`
        : 'Senden fehlgeschlagen – Code lokal gespeichert';
      showToast(sent ? `Gesendet: ${code}` : `Lokal gespeichert: ${code}`);
    } else {
      const copied = await copyText(code);
      el('phoneLatestStatus').textContent = copied
        ? 'Lokal gespeichert & in Zwischenablage kopiert'
        : 'Lokal gespeichert';
      showToast(copied ? `Kopiert: ${code}` : `Gescannt: ${code}`);
    }
  }

  function initCameraController() {
    state.camera = window.ScannerCamera.createCameraScanner({
      videoEl: el('scannerVideo'),
      onBarcode: (code, format) => {
        handlePhoneBarcode(code, format);
      },
      onError: (msg) => {
        el('cameraOverlayText').textContent = msg;
        el('cameraStartOverlay').classList.remove('hidden');
      },
      onStateChange: (camState) => {
        el('cameraStartOverlay').classList.toggle('hidden', camState.running);
        el('btnToggleCamera').textContent = camState.running ? 'Kamera stoppen' : 'Kamera starten';

        const torchBtn = el('btnTorch');
        torchBtn.classList.toggle('hidden', !(camState.running && camState.hasTorch));
        torchBtn.classList.toggle('active-torch', camState.torchEnabled);
        torchBtn.textContent = camState.torchEnabled ? 'Licht aus' : 'Licht';

        el('btnSwitchCamera').classList.toggle(
          'hidden',
          !(camState.running && camState.cameraCount > 1)
        );
      }
    });
  }

  // ==================== SHARED LIST & EXPORT ====================

  function renderScanList(items, containerId, countId, exportBtnId, clearBtnId) {
    const container = el(containerId);
    el(countId).textContent = String(items.length);
    el(exportBtnId).disabled = items.length === 0;
    el(clearBtnId).disabled = items.length === 0;

    if (items.length === 0) {
      container.innerHTML = '<div class="empty-list">Noch keine Einträge vorhanden.</div>';
      return;
    }

    container.innerHTML = '';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'scan-item';

      const left = document.createElement('div');
      const codeDiv = document.createElement('div');
      codeDiv.className = 'scan-item-code';
      codeDiv.textContent = item.code;

      const metaDiv = document.createElement('div');
      metaDiv.className = 'scan-item-meta';
      const timeText = new Date(item.ts || Date.now()).toLocaleTimeString('de-DE');
      metaDiv.textContent = `${window.ScannerValidator.formatLabel(item.format)} • ${timeText}`;

      left.appendChild(codeDiv);
      left.appendChild(metaDiv);
      row.appendChild(left);

      if ((item.count || 1) > 1) {
        const qty = document.createElement('span');
        qty.className = 'scan-item-qty';
        qty.textContent = `${item.count}×`;
        row.appendChild(qty);
      }

      row.addEventListener('click', async () => {
        const ok = await copyText(item.code);
        if (ok) showToast(`Kopiert: ${item.code}`);
      });

      container.appendChild(row);
    }
  }

  function downloadCsv(items, prefix) {
    if (!items || items.length === 0) return;
    const csv = window.ScannerValidator.buildExcelCsv(items);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${prefix}-${dateStamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ==================== SETTINGS MODAL ====================

  function openSettingsModal() {
    const cfg = getSavedConfig();
    if (cfg.locked) {
      return;
    }
    el('inputSupabaseUrl').value = cfg.supabaseUrl;
    el('inputSupabaseKey').value = cfg.supabaseAnonKey;
    el('settingsTestStatus').classList.add('hidden');
    el('settingsModal').classList.remove('hidden');
  }

  function closeSettingsModal() {
    el('settingsModal').classList.add('hidden');
  }

  function setSettingsTestStatus(message, isOk) {
    const statusEl = el('settingsTestStatus');
    statusEl.textContent = message;
    statusEl.className = `test-status ${isOk ? 'ok' : 'err'}`;
  }

  // ==================== INIT ====================

  function bindEvents() {
    el('tabPc').addEventListener('click', () => switchTab('pc'));
    el('tabPhone').addEventListener('click', () => switchTab('phone'));

    el('btnOpenSettings').addEventListener('click', openSettingsModal);
    el('btnBannerOpenSettings').addEventListener('click', openSettingsModal);
    el('btnBannerUseLocal').addEventListener('click', () => switchTab('phone'));
    el('btnCloseSettings').addEventListener('click', closeSettingsModal);

    el('settingsModal').addEventListener('click', (e) => {
      if (e.target === el('settingsModal')) closeSettingsModal();
    });

    el('btnTestSupabase').addEventListener('click', async () => {
      const url = el('inputSupabaseUrl').value.trim();
      const key = el('inputSupabaseKey').value.trim();
      if (!url || !key) {
        setSettingsTestStatus('Bitte Project URL und Anon Key eingeben.', false);
        return;
      }
      el('btnTestSupabase').disabled = true;
      setSettingsTestStatus('Verbindung wird getestet…', true);
      const res = await window.ScannerRealtime.testConnection(url, key);
      el('btnTestSupabase').disabled = false;
      setSettingsTestStatus(res.message, res.ok);
    });

    el('btnSaveSupabase').addEventListener('click', async () => {
      const url = el('inputSupabaseUrl').value.trim();
      const key = el('inputSupabaseKey').value.trim();
      if (!url || !key) {
        setSettingsTestStatus('Bitte Project URL und Anon Key ausfüllen.', false);
        return;
      }
      saveSupabaseConfig(url, key);
      closeSettingsModal();
      showToast('Supabase-Einstellungen gespeichert.');
      await startPcReceiverRoom(false);
    });

    el('btnResetSupabase').addEventListener('click', async () => {
      clearSupabaseConfig();
      el('inputSupabaseUrl').value = '';
      el('inputSupabaseKey').value = '';
      setSettingsTestStatus('Gespeicherte Daten gelöscht.', true);
      await startPcReceiverRoom(false);
    });

    // PC buttons
    el('btnNewRoom').addEventListener('click', () => startPcReceiverRoom(true));
    el('btnCopyPairingLink').addEventListener('click', async () => {
      if (!state.pcRoomId || !state.pcKey) return;
      const cfg = getSavedConfig();
      const embedConfig = cfg.fromDefault
        ? null
        : { supabaseUrl: cfg.supabaseUrl, supabaseAnonKey: cfg.supabaseAnonKey };
      const link = window.ScannerCrypto.buildPairingUrl(
        getBasePageUrl(),
        state.pcRoomId,
        state.pcKey,
        embedConfig
      );
      const ok = await copyText(link);
      showToast(ok ? 'Kopplungs-Link kopiert!' : 'Konnte Link nicht kopieren.');
    });

    el('btnPcCopyLatest').addEventListener('click', async () => {
      if (await copyText(state.pcLastCode)) {
        showToast(`Kopiert: ${state.pcLastCode}`);
      }
    });

    el('btnPcExportCsv').addEventListener('click', () => downloadCsv(state.pcScans, 'barcodes-pc'));
    el('btnPcClearList').addEventListener('click', () => {
      state.pcScans = [];
      renderScanList(state.pcScans, 'pcScanList', 'pcListCount', 'btnPcExportCsv', 'btnPcClearList');
    });

    // PC Preferences
    const savedDupes = localStorage.getItem(STORAGE_KEYS.countDupes);
    if (savedDupes !== null) el('chkPcCountDuplicates').checked = savedDupes === 'true';
    el('chkPcCountDuplicates').addEventListener('change', (e) => {
      localStorage.setItem(STORAGE_KEYS.countDupes, String(e.target.checked));
    });

    const savedAutoCopy = localStorage.getItem(STORAGE_KEYS.autoCopy);
    if (savedAutoCopy !== null) el('chkPcAutoCopy').checked = savedAutoCopy === 'true';
    el('chkPcAutoCopy').addEventListener('change', (e) => {
      localStorage.setItem(STORAGE_KEYS.autoCopy, String(e.target.checked));
    });

    // Phone controls
    el('btnStartCamera').addEventListener('click', () => state.camera.start());
    el('btnToggleCamera').addEventListener('click', () => {
      if (state.camera.isRunning()) state.camera.stop();
      else state.camera.start();
    });
    el('btnTorch').addEventListener('click', () => state.camera.toggleTorch());
    el('btnSwitchCamera').addEventListener('click', () => state.camera.switchCamera());

    el('btnPhoneTestSend').addEventListener('click', () => {
      handlePhoneBarcode('1234567890128', 'ean_13');
    });

    el('btnPhoneDisconnect').addEventListener('click', disconnectPhoneRoom);
    el('btnPhoneManualPair').addEventListener('click', async () => {
      const input = window.prompt(
        'Füge hier den kopierten Link vom PC ein (oder halte die Kamera einfach auf den QR-Code am PC):'
      );
      if (!input) return;
      const pairing = window.ScannerCrypto.parsePairingUrl(input);
      if (!pairing) {
        showToast('Ungültiger Kopplungs-Link.');
        return;
      }
      await connectPhoneToRoom(pairing);
    });

    el('btnPhoneCopyLatest').addEventListener('click', async () => {
      if (await copyText(state.phoneLastCode)) {
        showToast(`Kopiert: ${state.phoneLastCode}`);
      }
    });
    el('btnPhoneResend').addEventListener('click', async () => {
      if (!state.phoneLastCode) return;
      const sent = await sendPhoneScanToPc(state.phoneLastCode, 'code_128');
      showToast(sent ? 'Erneut an PC gesendet!' : 'Nicht mit PC verbunden.');
    });

    el('btnPhoneExportCsv').addEventListener('click', () =>
      downloadCsv(state.phoneScans, 'barcodes-handy')
    );
    el('btnPhoneClearList').addEventListener('click', () => {
      state.phoneScans = [];
      renderScanList(
        state.phoneScans,
        'phoneScanList',
        'phoneListCount',
        'btnPhoneExportCsv',
        'btnPhoneClearList'
      );
    });

    // Release camera when leaving browser tab / switching apps
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && state.camera && state.camera.isRunning()) {
        state.camera.stop();
      }
    });
  }

  function registerPwaServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  async function boot() {
    initCameraController();
    bindEvents();
    registerPwaServiceWorker();

    if (getSavedConfig().locked) {
      el('btnOpenSettings').classList.add('hidden');
      el('pcSetupBanner').classList.add('hidden');
    }

    const pairingFromUrl = window.ScannerCrypto.parsePairingUrl(window.location.href);
    if (pairingFromUrl) {
      // Remove sensitive key & Supabase credentials from visible browser address bar
      try {
        window.history.replaceState({}, document.title, getBasePageUrl());
      } catch (_e) {
        // Ignore history restriction
      }
      switchTab('phone');
      await connectPhoneToRoom(pairingFromUrl);
    } else if (window.innerWidth < 768) {
      switchTab('phone');
      await startPcReceiverRoom(true);
    } else {
      switchTab('pc');
      await startPcReceiverRoom(true);
    }
  }

  boot();
})();
