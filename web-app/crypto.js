((globalScope) => {
  'use strict';

  const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  function getCrypto() {
    if (typeof globalScope.crypto !== 'undefined' && globalScope.crypto) {
      return globalScope.crypto;
    }
    if (typeof require === 'function') {
      return require('crypto').webcrypto;
    }
    return null;
  }

  function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    const base64 =
      typeof btoa === 'function'
        ? btoa(bin)
        : Buffer.from(bytes).toString('base64');
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function base64UrlToBytes(b64u) {
    const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
    if (typeof atob === 'function') {
      const bin = atob(padded);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    return new Uint8Array(Buffer.from(padded, 'base64'));
  }

  /**
   * Generates a human-friendly, unambiguous 8-char room code (XXXX-XXXX).
   */
  function generateRoomId() {
    const cryptoApi = getCrypto();
    const bytes = new Uint8Array(8);
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
      cryptoApi.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 8; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    let out = '';
    for (let i = 0; i < 8; i++) {
      if (i === 4) out += '-';
      out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
    }
    return out;
  }

  /**
   * Generates a 256-bit AES key encoded as Base64URL.
   */
  function generateKeyBase64Url() {
    const cryptoApi = getCrypto();
    const bytes = new Uint8Array(32);
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
      cryptoApi.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 32; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return bytesToBase64Url(bytes);
  }

  async function importAesKey(keyBase64Url, usages) {
    const cryptoApi = getCrypto();
    if (!cryptoApi || !cryptoApi.subtle) {
      return null;
    }
    const raw = base64UrlToBytes(keyBase64Url);
    if (raw.length !== 32) {
      return null;
    }
    return cryptoApi.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
  }

  /**
   * Encrypts a JSON-serializable payload with AES-256-GCM (12-byte random IV).
   * Falls back to plain envelope only when WebCrypto subtle is unavailable (non-HTTPS dev).
   */
  async function encryptPayload(obj, keyBase64Url) {
    const cryptoApi = getCrypto();
    const aesKey = keyBase64Url ? await importAesKey(keyBase64Url, ['encrypt']) : null;
    if (!cryptoApi || !aesKey) {
      return { plain: true, data: obj };
    }

    const iv = new Uint8Array(12);
    cryptoApi.getRandomValues(iv);
    const encoded = new TextEncoder().encode(JSON.stringify(obj));
    const cipherBuf = await cryptoApi.subtle.encrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      encoded
    );

    return {
      v: 1,
      iv: bytesToBase64Url(iv),
      ct: bytesToBase64Url(new Uint8Array(cipherBuf))
    };
  }

  /**
   * Decrypts an encrypted (or non-HTTPS dev plain) envelope.
   */
  async function decryptPayload(envelope, keyBase64Url) {
    if (!envelope || typeof envelope !== 'object') {
      return null;
    }
    if (envelope.plain === true && envelope.data) {
      return envelope.data;
    }
    if (!envelope.iv || !envelope.ct || !keyBase64Url) {
      return null;
    }

    const aesKey = await importAesKey(keyBase64Url, ['decrypt']);
    const cryptoApi = getCrypto();
    if (!aesKey || !cryptoApi || !cryptoApi.subtle) {
      return null;
    }

    const iv = base64UrlToBytes(envelope.iv);
    const ct = base64UrlToBytes(envelope.ct);
    const plainBuf = await cryptoApi.subtle.decrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      ct
    );
    const jsonText = new TextDecoder().decode(plainBuf);
    return JSON.parse(jsonText);
  }

  /**
   * Builds pairing URL with room in query string and AES key (+ optional Supabase config) in URL hash.
   * Hash fragments are never sent to the static web host.
   */
  function buildPairingUrl(baseUrl, roomId, keyBase64Url, optionalSupabaseConfig) {
    const url = new URL(baseUrl);
    url.search = '';
    url.searchParams.set('room', roomId);

    const hashParams = new URLSearchParams();
    if (keyBase64Url) {
      hashParams.set('key', keyBase64Url);
    }
    if (
      optionalSupabaseConfig &&
      optionalSupabaseConfig.supabaseUrl &&
      optionalSupabaseConfig.supabaseAnonKey
    ) {
      hashParams.set('su', optionalSupabaseConfig.supabaseUrl.trim());
      hashParams.set('sk', optionalSupabaseConfig.supabaseAnonKey.trim());
    }
    url.hash = hashParams.toString();
    return url.toString();
  }

  /**
   * Parses a pairing URL (full URL or relative/query+hash) into roomId, key, and optional Supabase config.
   */
  function parsePairingUrl(urlString) {
    if (typeof urlString !== 'string' || !urlString.trim()) {
      return null;
    }
    try {
      const parsed = new URL(urlString.trim(), 'https://scanner.local');
      const room = (parsed.searchParams.get('room') || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(room)) {
        return null;
      }
      const rawHash = parsed.hash ? parsed.hash.replace(/^#/, '') : '';
      const hashParams = new URLSearchParams(rawHash);
      const key = (hashParams.get('key') || '').trim();
      const supabaseUrl = (hashParams.get('su') || '').trim();
      const supabaseAnonKey = (hashParams.get('sk') || '').trim();

      return {
        roomId: room,
        key,
        supabaseUrl,
        supabaseAnonKey
      };
    } catch (_e) {
      return null;
    }
  }

  const api = {
    generateRoomId,
    generateKeyBase64Url,
    encryptPayload,
    decryptPayload,
    buildPairingUrl,
    parsePairingUrl
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.ScannerCrypto = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
