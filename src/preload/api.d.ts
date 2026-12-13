import type { VaultSnapshot, VaultSubDir } from '../core/types'

export interface ForgeApi {
  getVaultSnapshot: () => Promise<VaultSnapshot>
  openVaultDirectory: (subDir?: VaultSubDir) => Promise<{ ok: boolean; path: string }>
  getAppVersion: () => Promise<string>
}

declare global {
  interface Window {
    forgeApi: ForgeApi
  }
}
