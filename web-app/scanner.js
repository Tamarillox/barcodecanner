((globalScope) => {
  'use strict';

  function isInfraredCamera(label) {
    return /\b(ir|infrared|depth|hello)\b/i.test(label || '');
  }

  function isRearCamera(label) {
    return /\b(rear|back|environment|rück)\b/i.test(label || '');
  }

  function mapCameraError(err) {
    const name = (err && err.name) || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Kamera-Zugriff verweigert. Bitte erlaube die Kamera für diese Webseite in den Browser-Einstellungen.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Keine Kamera gefunden.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Die Kamera wird gerade von einer anderen App verwendet.';
    }
    if (name === 'SecurityError') {
      return 'Kamera-Zugriff benötigt eine sichere HTTPS-Verbindung.';
    }
    return `Kamera konnte nicht gestartet werden (${(err && err.message) || name || 'Fehler'}).`;
  }

  function mapZxingFormat(zxingFormat, ZXing) {
    switch (zxingFormat) {
      case ZXing.BarcodeFormat.EAN_13:
        return 'ean_13';
      case ZXing.BarcodeFormat.EAN_8:
        return 'ean_8';
      case ZXing.BarcodeFormat.CODE_128:
        return 'code_128';
      case ZXing.BarcodeFormat.QR_CODE:
        return 'qr_code';
      default:
        return null;
    }
  }

  function createCameraScanner({ videoEl, onBarcode, onError, onStateChange }) {
    let stream = null;
    let videoTrack = null;
    let devices = [];
    let currentDeviceId = null;
    let preferredDeviceId = null;
    let torchEnabled = false;
    let hasTorchSupport = false;
    let running = false;
    let rafId = null;
    let lastScanTime = 0;
    let isDetecting = false;
    let nativeDetector = null;
    let zxingReader = null;
    let canvas = null;
    let ctx = null;
    let audioCtx = null;

    const cooldownMap = new Map();

    function notifyState() {
      if (typeof onStateChange === 'function') {
        onStateChange({
          running,
          hasTorch: hasTorchSupport,
          torchEnabled,
          cameraCount: devices.length,
          engine: nativeDetector ? 'native' : 'zxing'
        });
      }
    }

    function playBeep() {
      try {
        const AudioCtx = globalScope.AudioContext || globalScope.webkitAudioContext;
        if (AudioCtx) {
          if (!audioCtx) {
            audioCtx = new AudioCtx();
          }
          if (audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
          }
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(1040, audioCtx.currentTime);
          gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.09);
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start();
          osc.stop(audioCtx.currentTime + 0.09);
        }
      } catch (_e) {
        // Ignore audio restrictions
      }
      if (navigator.vibrate) {
        try {
          navigator.vibrate(60);
        } catch (_e) {
          // Ignore vibration errors
        }
      }
    }

    async function initDetector() {
      if (typeof globalScope.BarcodeDetector === 'function') {
        try {
          const wanted = ['ean_13', 'ean_8', 'code_128', 'qr_code'];
          if (typeof globalScope.BarcodeDetector.getSupportedFormats === 'function') {
            const supported = await globalScope.BarcodeDetector.getSupportedFormats();
            const available = wanted.filter((f) => supported.includes(f));
            if (available.length === wanted.length) {
              nativeDetector = new globalScope.BarcodeDetector({ formats: available });
              return true;
            }
          } else {
            nativeDetector = new globalScope.BarcodeDetector({ formats: wanted });
            return true;
          }
        } catch (_e) {
          nativeDetector = null;
        }
      }

      if (globalScope.ZXing && globalScope.ZXing.MultiFormatReader) {
        const Z = globalScope.ZXing;
        const reader = new Z.MultiFormatReader();
        const hints = new Map();
        hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [
          Z.BarcodeFormat.EAN_13,
          Z.BarcodeFormat.EAN_8,
          Z.BarcodeFormat.CODE_128,
          Z.BarcodeFormat.QR_CODE
        ]);
        hints.set(Z.DecodeHintType.TRY_HARDER, true);
        reader.setHints(hints);
        zxingReader = reader;

        canvas = document.createElement('canvas');
        ctx = canvas.getContext('2d', { willReadFrequently: true });
        return true;
      }

      return false;
    }

    async function listUsableCameras() {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
        return [];
      }
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        const cams = all.filter((d) => d.kind === 'videoinput');
        const nonIr = cams.filter((d) => !isInfraredCamera(d.label));
        return nonIr.length > 0 ? nonIr : cams;
      } catch (_e) {
        return [];
      }
    }

    async function requestStream(deviceId) {
      const primary = deviceId
        ? {
            deviceId: { exact: deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          }
        : {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          };

      try {
        return await navigator.mediaDevices.getUserMedia({ video: primary, audio: false });
      } catch (err) {
        if (err && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError')) {
          return navigator.mediaDevices.getUserMedia({
            video: deviceId ? { deviceId: { exact: deviceId } } : true,
            audio: false
          });
        }
        throw err;
      }
    }

    function stopTracks() {
      if (stream) {
        try {
          stream.getTracks().forEach((t) => t.stop());
        } catch (_e) {
          // Ignore
        }
        stream = null;
      }
      videoTrack = null;
      torchEnabled = false;
      hasTorchSupport = false;
      if (videoEl) {
        videoEl.srcObject = null;
      }
    }

    async function attachStream(newStream) {
      stopTracks();
      stream = newStream;
      videoTrack = newStream.getVideoTracks()[0] || null;
      currentDeviceId = videoTrack && videoTrack.getSettings ? videoTrack.getSettings().deviceId : null;
      videoEl.srcObject = newStream;

      try {
        await videoEl.play();
      } catch (_e) {
        // Ignore autoplay quirk when muted + playsinline
      }

      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        try {
          const caps = videoTrack.getCapabilities();
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            videoTrack.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
          }
          hasTorchSupport = Boolean(caps.torch);
        } catch (_e) {
          hasTorchSupport = false;
        }
      }
    }

    function shouldEmitCode(code) {
      const now = Date.now();
      const prev = cooldownMap.get(code) || 0;
      if (now - prev < 1500) {
        return false;
      }
      cooldownMap.set(code, now);
      return true;
    }

    async function scanFrame(timestamp) {
      if (!running) return;

      if (
        !isDetecting &&
        timestamp - lastScanTime >= 110 &&
        videoEl.readyState >= 2 &&
        videoEl.videoWidth > 0 &&
        videoEl.videoHeight > 0
      ) {
        isDetecting = true;
        lastScanTime = timestamp;

        try {
          let foundCode = null;
          let foundFormat = null;

          if (nativeDetector) {
            const results = await nativeDetector.detect(videoEl);
            for (const item of results) {
              const fmt = String(item.format || '').toLowerCase();
              const raw = String(item.rawValue || '').trim();
              if (fmt === 'qr_code' && globalScope.ScannerCrypto.parsePairingUrl(raw)) {
                foundCode = raw;
                foundFormat = 'qr_code';
                break;
              }
              const valid = globalScope.ScannerValidator.validateBarcode(raw, fmt);
              if (valid) {
                foundCode = valid;
                foundFormat = fmt;
                break;
              }
            }
          } else if (zxingReader && ctx && globalScope.ZXing) {
            const Z = globalScope.ZXing;
            const vw = videoEl.videoWidth;
            const vh = videoEl.videoHeight;
            const cropW = Math.floor(vw * 0.88);
            const cropH = Math.floor(vh * 0.72);
            const cropX = Math.floor((vw - cropW) / 2);
            const cropY = Math.floor((vh - cropH) / 2);

            const targetW = Math.min(860, cropW);
            const targetH = Math.max(80, Math.round((cropH * targetW) / cropW));

            if (canvas.width !== targetW || canvas.height !== targetH) {
              canvas.width = targetW;
              canvas.height = targetH;
            }
            ctx.drawImage(videoEl, cropX, cropY, cropW, cropH, 0, 0, targetW, targetH);

            try {
              const source = new Z.HTMLCanvasElementLuminanceSource(canvas);
              const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(source));
              const result = zxingReader.decodeWithState(bitmap);
              if (result) {
                const raw = String(result.getText() || '').trim();
                const fmt = mapZxingFormat(result.getBarcodeFormat(), Z);
                if (fmt === 'qr_code' && globalScope.ScannerCrypto.parsePairingUrl(raw)) {
                  foundCode = raw;
                  foundFormat = 'qr_code';
                } else if (fmt) {
                  const valid = globalScope.ScannerValidator.validateBarcode(raw, fmt);
                  if (valid) {
                    foundCode = valid;
                    foundFormat = fmt;
                  }
                }
              }
            } catch (_notFound) {
              // Normal when no barcode is currently in frame
            } finally {
              zxingReader.reset();
            }
          }

          if (foundCode && shouldEmitCode(foundCode)) {
            playBeep();
            if (typeof onBarcode === 'function') {
              onBarcode(foundCode, foundFormat);
            }
          }
        } catch (_e) {
          // Ignore transient frame errors
        } finally {
          isDetecting = false;
        }
      }

      if (running) {
        rafId = requestAnimationFrame(scanFrame);
      }
    }

    async function start(deviceIdOverride) {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        if (typeof onError === 'function') {
          onError('Kamera nicht verfügbar. Bitte öffne diese Seite über eine sichere HTTPS-Adresse.');
        }
        return false;
      }

      const detectorOk = await initDetector();
      if (!detectorOk) {
        if (typeof onError === 'function') {
          onError('Barcode-Erkennung konnte nicht initialisiert werden.');
        }
        return false;
      }

      const targetId = deviceIdOverride !== undefined ? deviceIdOverride : preferredDeviceId;
      let newStream;
      try {
        newStream = await requestStream(targetId);
      } catch (err) {
        if (targetId) {
          preferredDeviceId = null;
          try {
            newStream = await requestStream(null);
          } catch (retryErr) {
            if (typeof onError === 'function') onError(mapCameraError(retryErr));
            return false;
          }
        } else {
          if (typeof onError === 'function') onError(mapCameraError(err));
          return false;
        }
      }

      await attachStream(newStream);
      devices = await listUsableCameras();

      // Auto-select rear camera on Surface / Windows if OS ignored facingMode
      if (!targetId && devices.length > 1) {
        const label = (videoTrack && videoTrack.label) || '';
        if (!isRearCamera(label)) {
          const rear = devices.find((d) => isRearCamera(d.label));
          if (rear && rear.deviceId && rear.deviceId !== currentDeviceId) {
            try {
              const rearStream = await requestStream(rear.deviceId);
              await attachStream(rearStream);
            } catch (_e) {
              // Keep current camera
            }
          }
        }
      }

      running = true;
      notifyState();
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(scanFrame);
      return true;
    }

    function stop() {
      running = false;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      stopTracks();
      notifyState();
    }

    async function switchCamera() {
      if (devices.length < 2) return;
      const idx = devices.findIndex((d) => d.deviceId === currentDeviceId);
      const next = devices[(idx + 1) % devices.length];
      if (!next || !next.deviceId) return;
      preferredDeviceId = next.deviceId;
      await start(next.deviceId);
    }

    async function toggleTorch() {
      if (!videoTrack || !hasTorchSupport) return false;
      const next = !torchEnabled;
      try {
        await videoTrack.applyConstraints({ advanced: [{ torch: next }] });
        torchEnabled = next;
        notifyState();
        return next;
      } catch (_e) {
        return torchEnabled;
      }
    }

    return {
      start,
      stop,
      switchCamera,
      toggleTorch,
      isRunning: () => running
    };
  }

  globalScope.ScannerCamera = {
    createCameraScanner
  };
})(typeof window !== 'undefined' ? window : globalThis);
