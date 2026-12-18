import { contextBridge } from 'electron';

/**
 * Minimal, audited bridge. The renderer is a regular web app — it gets only
 * inert shell metadata. All privileged capability stays behind server-side
 * APIs with policy gates; nothing sensitive is exposed here on purpose.
 */
contextBridge.exposeInMainWorld('cortexDesktop', {
  embedded: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron ?? null,
    node: process.versions.node ?? null,
    chrome: process.versions.chrome ?? null,
  },
});
