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
  restart: "Restart",
  view: {
    horizon: "Horizon view",
    globe: "Globe view",
  },

  // Not wired to the globe yet
  layers: {
    clouds: "Clouds",
    lightning: "Lightning",
    aurora: "Aurora",
  },

  // Each look's name is a setting: CONFIG.film.<look>.name
  film: {
    none: "None",
  },

  settings: {
    timeOfDay: "Time of day",
    utc: "UTC",
    dayOfYear: "Day of the year",
    dateLocale: "en-GB",   // how the date reads: "10 Oct"
    orbitPosition: "Orbit position",
    compass: { north: "N", south: "S", east: "E", west: "W" },
  },

  // Names for the weather data in the dev editor
  weather: {
    humidity: "Humidity",
    temperature: "Temperature",
    wind: "Wind speed",
  },
};
