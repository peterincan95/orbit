/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the streaming tiles are, ending in a slash (default "tiles/", on the dev server) */
  readonly VITE_TILES_URL?: string;
  /** Where the live weather is, ending in a slash (default "data/live/", on the dev server) */
  readonly VITE_FEED_URL?: string;
}
