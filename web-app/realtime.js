((globalScope) => {
  'use strict';

  function createClient(supabaseUrl, supabaseAnonKey) {
    if (!globalScope.supabase || typeof globalScope.supabase.createClient !== 'function') {
      throw new Error('Supabase-Bibliothek konnte nicht geladen werden.');
    }
    return globalScope.supabase.createClient(supabaseUrl.trim(), supabaseAnonKey.trim(), {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      },
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    });
  }

  class RealtimeRoomClient {
    constructor() {
      this.client = null;
      this.channel = null;
      this.roomId = null;
      this.encryptionKey = null;
      this.role = 'pc';
      this.clientId = null;
      this.isConnected = false;
    }

    async connect({
      supabaseUrl,
      supabaseAnonKey,
      roomId,
      encryptionKey,
      role,
      onStatusChange,
      onPresenceChange,
      onScanReceived
    }) {
      await this.disconnect();

      this.roomId = roomId;
      this.encryptionKey = encryptionKey;
      this.role = role || 'pc';
      this.clientId = `${this.role}-${Math.random().toString(36).slice(2, 9)}`;

      this.client = createClient(supabaseUrl, supabaseAnonKey);
      const channelName = `scanner-room:${roomId}`;

      this.channel = this.client.channel(channelName, {
        config: {
          broadcast: { self: false, ack: true },
          presence: { key: this.clientId }
        }
      });

      this.channel.on('broadcast', { event: 'scan' }, async (msg) => {
        try {
          const envelope = msg && msg.payload;
          const data = await globalScope.ScannerCrypto.decryptPayload(
            envelope,
            this.encryptionKey
          );
          if (data && typeof data.code === 'string' && typeof onScanReceived === 'function') {
            onScanReceived(data);
          }
        } catch (_e) {
          // Ignore malformed or wrong-key packets
        }
      });

      this.channel.on('presence', { event: 'sync' }, () => {
        if (!this.channel || typeof onPresenceChange !== 'function') return;
        const state = this.channel.presenceState();
        let phones = 0;
        let pcs = 0;
        for (const key of Object.keys(state)) {
          const entries = state[key] || [];
          for (const entry of entries) {
            if (entry.role === 'phone') phones++;
            else if (entry.role === 'pc') pcs++;
          }
        }
        onPresenceChange({ phones, pcs, total: phones + pcs });
      });

      if (typeof onStatusChange === 'function') {
        onStatusChange('connecting', null);
      }

      this.channel.subscribe(async (status, err) => {
        if (status === 'SUBSCRIBED') {
          this.isConnected = true;
          try {
            await this.channel.track({
              role: this.role,
              joinedAt: Date.now()
            });
          } catch (_e) {
            // Presence track errors are non-fatal
          }
          if (typeof onStatusChange === 'function') {
            onStatusChange('connected', null);
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          this.isConnected = false;
          if (typeof onStatusChange === 'function') {
            onStatusChange('error', (err && err.message) || status);
          }
        } else if (status === 'CLOSED') {
          this.isConnected = false;
          if (typeof onStatusChange === 'function') {
            onStatusChange('closed', null);
          }
        }
      });
    }

    async sendScan(scanPayload) {
      if (!this.channel || !this.isConnected) {
        return false;
      }
      const envelope = await globalScope.ScannerCrypto.encryptPayload(
        scanPayload,
        this.encryptionKey
      );
      const res = await this.channel.send({
        type: 'broadcast',
        event: 'scan',
        payload: envelope
      });
      return res === 'ok';
    }

    async disconnect() {
      this.isConnected = false;
      const ch = this.channel;
      const cl = this.client;
      this.channel = null;
      this.client = null;

      if (ch && cl) {
        try {
          await cl.removeChannel(ch);
        } catch (_e) {
          // Ignore cleanup errors
        }
      }
    }
  }

  /**
   * Tests whether the provided Supabase URL and Anon Key can establish a Realtime subscription.
   */
  function testConnection(supabaseUrl, supabaseAnonKey) {
    return new Promise((resolve) => {
      let client;
      let channel;
      let settled = false;

      const finish = async (ok, message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (channel && client) {
          try {
            await client.removeChannel(channel);
          } catch (_e) {
            // Ignore
          }
        }
        resolve({ ok, message });
      };

      const timer = setTimeout(() => {
        finish(false, 'Zeitüberschreitung beim Verbinden mit Supabase.');
      }, 8000);

      try {
        client = createClient(supabaseUrl, supabaseAnonKey);
        const testRoom = `test-check-${Math.random().toString(36).slice(2, 8)}`;
        channel = client.channel(testRoom);
        channel.subscribe((status, err) => {
          if (status === 'SUBSCRIBED') {
            finish(true, 'Verbindung zu Supabase erfolgreich!');
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            finish(
              false,
              `Verbindung fehlgeschlagen (${(err && err.message) || status}). Bitte prüfe URL und Schlüssel.`
            );
          }
        });
      } catch (err) {
        finish(false, (err && err.message) || 'Ungültige Supabase-Daten.');
      }
    });
  }

  const api = {
    RealtimeRoomClient,
    testConnection
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.ScannerRealtime = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
