// Every piece of text the app shows.
export const STRINGS = {
  title: "Orbit",
  copyright: "©Peter Atwood MMXXVI",

  // Placeholders: lorem ipsum until the copy is written
  globeLabel: "Lorem ipsum dolor sit amet, consectetur adipiscing",
  noWebGL: "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.",
  loadError: "Lorem ipsum dolor sit amet, consectetur adipiscing elit.",

  menu: {
    label: "Menu",
    layers: "Layers",
    look: "Look",
    settings: "Settings",
  },
  clock: "Clock",
  info: {
    label: "Info",
    close: "Close",
    about: "",   // a description of the app, above the credits: not shown while it's empty
    heading: "Data credits",
    credits: [
      { data: "Clouds, lightning", source: "NOAA, Global Mosaic of Geostationary Satellite Imagery", url: "https://registry.opendata.aws/noaa-gmgsi/" },
      { data: "Polar clouds", source: "Solar System Scope, CC BY 4.0, adapted", url: "https://www.solarsystemscope.com/textures/" },
      { data: "Wind", source: "NOAA, Global Forecast System", url: "https://registry.opendata.aws/noaa-gfs-bdp-pds/" },
      { data: "Ocean currents", source: "Generated using E.U. Copernicus Marine Service Information", url: "https://doi.org/10.48670/moi-00016" },
      { data: "Land", source: "NASA, Blue Marble: Next Generation", url: "https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/" },
      { data: "City lights, water", source: "Tom Patterson, Natural Earth III", url: "https://www.shadedrelief.com/natural3/pages/textures.html" },
      { data: "Terrain, ocean depth", source: "GEBCO Compilation Group (2026), GEBCO 2026 Grid", url: "https://doi.org/10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa" },
    ],
  },
  view: {
    horizon: "Horizon view",
    globe: "Globe view",
  },

  layers: {
    clouds: "Clouds",
    lightning: "Lightning",
    aurora: "Aurora",
    lights: "City lights",
    wind: "Wind",
    currents: "Ocean currents",
  },

  // Each look's name is a setting: CONFIG.film.<look>.name
  film: {
    none: "None",
  },

  settings: {
    live: "Live",
    replay: "Replay",
    timeOfDay: "Time of day",
    utc: "UTC",
    dayOfYear: "Day of the year",
    dateLocale: "en-US",   // how dates read: "Oct 10"
    localTime: "Use local time",
    orbitSpeed: "Orbit speed",
    degreesPerSecond: "°/s",
    slower: "Slower",
    faster: "Faster",
  },
};
