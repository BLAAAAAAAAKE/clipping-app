// Where the TikTok login lives between app runs (FR-44). Tokens are encrypted with the operating
// system's key store (Electron safeStorage: DPAPI on Windows, Keychain on macOS, libsecret on
// Linux) before they touch the disk. Never plain JSON, never in the repo.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError } from './errors';
import { accessTokenUsable, refreshTokenUsable, TikTokError, type TikTokTokens } from './tiktok';

/** The parts of Electron's safeStorage we use (passed in so tests can use a stand-in). */
export interface Encryptor {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export const notConnected = () =>
  new AppError('TIKTOK_NOT_CONNECTED', 'Not connected to TikTok.', 'Click "Connect TikTok" to log in.');

export class TokenStore {
  constructor(private file: string, private crypto: Encryptor) {}

  load(): TikTokTokens | null {
    let raw: Buffer;
    try {
      raw = readFileSync(this.file);
    } catch {
      return null; // no file = never connected
    }
    try {
      return JSON.parse(this.crypto.decryptString(raw)) as TikTokTokens;
    } catch {
      // Can't decrypt (e.g. copied from another computer or user): treat as logged out.
      this.clear();
      return null;
    }
  }

  save(t: TikTokTokens): void {
    if (!this.crypto.isEncryptionAvailable()) {
      // Refuse rather than fall back to plain text.
      throw new AppError('TIKTOK_FAILED', "Can't store the TikTok login securely on this computer.", 'Your system key store (e.g. the Linux keyring) is not available.');
    }
    mkdirSync(dirname(this.file), { recursive: true });
    // Write to a temp file, then rename: a crash mid-write can't leave a half-written file.
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, this.crypto.encryptString(JSON.stringify(t)), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}

/**
 * Hands out a working access token, refreshing it when it's about to expire. TikTok replaces the
 * refresh token on every refresh and the old one stops working, so the new pair is saved at once.
 */
export class TikTokSession {
  private refreshing: Promise<TikTokTokens> | null = null;

  constructor(
    private store: TokenStore,
    private refresh: (refreshToken: string) => Promise<TikTokTokens>,
    private now: () => number = Date.now,
  ) {}

  connected(): boolean {
    const t = this.store.load();
    return !!t && refreshTokenUsable(t, this.now());
  }

  async accessToken(): Promise<string> {
    const t = this.store.load();
    if (!t || !refreshTokenUsable(t, this.now())) {
      if (t) this.store.clear();
      throw notConnected();
    }
    if (accessTokenUsable(t, this.now())) return t.accessToken;
    // One refresh at a time, even if two calls arrive together (a second refresh would use a dead token).
    this.refreshing ??= this.refresh(t.refreshToken)
      .then((fresh) => {
        this.store.save(fresh);
        return fresh;
      })
      .catch((e) => {
        if (e instanceof TikTokError && e.needsReconnect) {
          this.store.clear();
          throw notConnected();
        }
        throw e;
      })
      .finally(() => {
        this.refreshing = null;
      });
    return (await this.refreshing).accessToken;
  }
}
