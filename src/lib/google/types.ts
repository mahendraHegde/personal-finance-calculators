// Minimal typings for the Google Identity Services + Picker globals we use,
// so we avoid pulling in @types packages and keep eslint happy (no `any`).

export interface TokenResponse {
  access_token?: string;
  /** The token's lifetime in seconds. Google's reference doesn't give its type, so it is read as
   *  either a number or text (see `lifetimeMs`). */
  expires_in?: number | string;
  error?: string;
}

/** GIS routes interaction-required / popup failures to error_callback (NOT the
 *  success callback), so prompt:"none" silent failures must be handled here or
 *  the token request hangs forever. */
export interface TokenError {
  type?: string;
  message?: string;
}

export interface TokenClient {
  callback: (resp: TokenResponse) => void;
  error_callback?: (err: TokenError) => void;
  /** `login_hint` (an address) pre-selects that account: "When successful, account selection is
   *  skipped." */
  requestAccessToken: (opts?: { prompt?: string; login_hint?: string }) => void;
}

export interface GoogleAccountsOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (resp: TokenResponse) => void;
  }) => TokenClient;
}

export interface PickerDocument {
  id: string;
  name?: string;
  mimeType?: string;
}

export interface PickerResponse {
  action: string;
  docs?: PickerDocument[];
}

declare global {
  interface Window {
    google?: {
      accounts?: { oauth2?: GoogleAccountsOAuth2 };
      picker?: unknown;
    };
    gapi?: {
      load: (name: string, cb: () => void) => void;
    };
  }
}

export {};
