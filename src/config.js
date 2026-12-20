// Everything that shapes the globe's look. Values are read when drawing, so
// the dev editor can change them live. Distances on the globe are in Earth
// radii unless a comment says otherwise.
export const CONFIG = {
  view: {
    mode: "horizon", // globe or horizon, the view to start in
    latitude: 30, // degrees, -85 to 85, start view
    longitude: -30, // degrees, -180 to 180, start view
    zoom: 0, // 0–1, start view in the globe view: 0 = whole globe, 1 = globe fills the screen
    fieldOfView: 28, // degrees, 8–60, lower is flatter
    margin: 0.16, // 0–0.6, empty space around the globe at the lowest zoom
    maxLatitude: 85, // degrees, 0–89, how near a pole the view can go
  },

  horizon: {
    position: 0.5, // 0–1, height of the horizon on the screen, from the bottom
    curved: 0.9, // 0.3–3, globe's radius on screen in screen widths, zoomed out (more curved)
    flat: 3, // 0.5–4, the same, zoomed in (flatter)
    zoom: 0.1, // 0–1, start view in the horizon view
    heading: 0, // degrees, -180–180, start turn in the horizon view (right-drag turns it)
    transition: 1.4, // seconds, 0.2–4, the glide between views
  },

  controls: {
    spinSpeed: 1, // 0–3, 1 = the surface follows the pointer
    inertia: 0.9, // seconds, 0–4, how long a released spin coasts
    maxSpin: 160, // degrees per second, 30–360, fastest a release can throw it
    zoomSpeed: 1, // 0–3
    zoomSmoothing: 0.14, // seconds, 0–0.6
    autoRotate: 0, // degrees per second, -10 to 10
    locked: true, // the pointer and keys can't move the globe
  },

  // The title card, as if printed on old film: its own grain, weave and glow
  title: {
    color: "#ffcf24",
    weight: 500, // 400–900
    grain: 0.305, // 0–1
    grainSize: 1.1, // pixels, 0.3–4
    weave: 0,      // share of the screen's height, 0–0.01, how far the frame wanders
    halation: 0.545, // 0–1, the red glow hugging the letters
    halationColor: "#ff3a12",
    halationSize: 0.045, // share of the letters' height, 0–0.3
    bloom: 0.245, // 0–1, the wide glow round them
    flicker: 0,    // 0–0.4
    dust: 0,    // 0–1, the chance of dust on a frame
    fps: 24, // 6–60, film frames per second for grain, weave and dust
  },

  // The opening: black fades away, the title comes and goes, then the menu
  intro: {
    fadeFromBlack: 1.5, // seconds, 0–10
    titleDelay: 2, // seconds, 0–10, from the start of the fade to the title
    titleFadeIn: 2, // seconds, 0–6
    titleHold: 3, // seconds, 0–10
    titleFadeOut: 2, // seconds, 0–6
    menuDelay: 0.5, // seconds, 0–4, after the title has gone
  },

  menu: {
    revealZone: 0.33, // 0.1–0.6, share of the screen from the top where the pointer shows the menu
    fadeIn: 0.25, // seconds, 0–3
    fadeOut: 0.25, // seconds, 0–4
    hideDelay: 0,   // seconds, 0–4, before it fades once the pointer leaves
    firstHold: 3, // seconds, 0–10, it stays after the opening before following the pointer
  },
  restart: {
    idle: 2.5, // seconds, 0.5–10, the button fades this long after the pointer stops
    fadeToBlack: 0.8, // seconds, 0–3, before the opening plays again
  },

  // The scenic orbit: the camera flies a great circle, looking off to one side
  orbit: {
    // A fixed path round the globe: a great circle tilted to the equator
    inclination: 45, // degrees, 0–90, the path's tilt to the equator
    node: -90, // degrees, -180 to 180, the longitude where the path crosses the equator going north
    start: 60, // degrees, 0–360, where on the path it starts, from that crossing
    look: 0, // degrees, -180 to 180, where it looks, from the way it's going (0 = ahead, 90 = to the right)
    sunrise: 79, // degrees, 0–120, the sun's angle from overhead at the horizon ahead at the start; more is darker (0 = start where set)
    speed: 0.5, // degrees of arc per second, 0–10 (0 = still): set by the Settings stepper, one of speeds
    speeds: [0.5, 1.5, 3], // degrees per second, the Settings stepper's steps, slowest first
    centre: 0.5, // 0–1, where the globe view's middle lands on returning to the orbit: from the horizon (0) to the bottom of the screen (1)
  },

  sun: {
    time: "2024-10-10T04:15:00Z", // UTC
    smoothing: 0.11, // seconds, 0–2, how the sun eases to a time set with the slider
    dayOfYear: 284, // 1–365, the date the sun is set to (172 = 21 June, 355 = 21 December)
    visible: true,  // the sun's disc in the sky (its glow in the air stays)
    intensity: 15.6, // 0–40
    color: "#fff4e6",
    twilightSoftness: 0.03, // 0–0.2, width of the day and night edge
    discSize: 0.011, // radians, 0–0.05, the real sun is 0.0047
    discBrightness: 90, // 0–400
  },

  land: {
    brightness: 1.5, // 0–4
    saturation: 1.05, // 0–2
    contrast: 1.05, // 0.5–2
    tint: "#ffffff",
    relief: 1.9, // 0–5, strength of terrain shading
  },

  ocean: {
    deepColor: "#03121f",
    shallowColor: "#0f4a66",
    depthContrast: 1.4, // 0.2–4, how quickly shallow turns to deep
    imagery: 0.8, // 0–2, how much of the satellite colour shows
    glint: 1.34, // 0–4, brightness of the sun's reflection
    roughness: 0.136, // 0.05–0.8, higher spreads the reflection
    roughnessVariation: 0.35, // 0–1, streaks in the reflection
  },

  // The Layers menu switches these, fading them in and out
  layers: {
    fade: 0.6, // seconds, 0–3, how long a layer takes to fade in or out
  },

  clouds: {
    visible: true,
    opacity: 0.53, // 0–1
    coverage: 0.16, // 0–0.6, higher thins the clouds out
    softness: 0.84, // 0.1–1
    brightness: 0.9, // 0–2
    color: "#ffffff",
    height: 0.0035, // Earth radii, 0–0.02
    shadow: 0.6, // 0–1, darkness of shadows on the surface
    relief: 1.6, // 0–5, strength of shading within the clouds
    driftSpeed: 0.02, // degrees per second, -0.5 to 0.5, the still map near the poles
    // Satellite clouds: a day of weather, 9–10 Oct 2024 (scripts/prep_storms.py)
    satellite: true, // off: the still cloud map everywhere
    startTime: "2024-10-10T00:00:00Z", // UTC, where the day's loop starts
    hoursPerSecond: 0.25, // 0–2, how fast the day plays
    clearAt: 283, // kelvin, 230–300, cloud tops warmer than this are clear
    solidAt: 236, // kelvin, 200–280, colder than this are solid cloud
    detail: 14, // kelvin, 0–40, strength of the fine detail added to the satellite clouds
    detailScale: 260, // 50–1000, size of that detail (higher is finer)
    moonlight: 3, // 0–10, how much the night light shows the clouds
  },

  lightning: {
    visible: true,
    rate: 45,  // flashes per second over the whole globe, 0–400 (the real Earth has about 45)
    brightness: 14, // 0–40
    size: 0.0108, // Earth radii, 0.001–0.03, the glow round a flash (0.006 is about 40 km)
    decay: 0.028, // seconds, 0.02–0.3, how fast each stroke fades
    tropics: 35, // degrees of latitude, 0–90, where storms flash half as often as at the equator, falling off fast beyond (0 = the same everywhere)
    color: "#b4c4fe",
  },

  aurora: {
    visible: true,
    kp: 4.5, // 0–9, storm strength: the oval grows towards the equator (the real storm reached 8.7 late on 10 Oct)
    brightness: 1.26, // 0–5
    speed: 3.06, // 0–5, how fast the curtains move
    green: "#3dff7a",
    red: "#ff3050",
  },

  night: {
    visible: true, // the city lights, in the Layers menu
    lightsColor: "#ffc64d",
    lightsBrightness: 9, // 0–40
    lightsCore: 1.2, // 0.5–3, higher keeps only the brightest cities
    glow: 0.6, // 0–4, light scattered around cities
    cloudBlock: 0.8, // 0–1, how much clouds hide city lights
    switchVariation: 0.35, // 0–1, how unevenly lights come on along the dusk line (0 = a smooth gradient)
    switchScale: 18, // 2–80, size of the patches that switch together: higher is smaller
    switchPatchiness: 0.45, // 0–1, regional (0) to local (1) variation
    ambientColor: "#4f78b8",
    ambient: 0.9, // 0–3, faint light on the night side
  },

  atmosphere: {
    density: 1, // 0–4, 1 = real
    thickness: 2.74, // 0.5–4, 1 = real
    brightness: 1.25, // 0–3
    haze: 1, // 0–6, dust and moisture, 1 = real
    hazeFocus: 0.78, // 0–0.95, how tightly haze glows around the sun
    multipleScattering: 1, // 0–2
    skyLight: 1, // 0–3, light the sky casts on the surface
    rayleighColor: "#74acff", // colour of scattered light, #74acff = real
    ozone: 1, // 0–4, deepens the blue at twilight
  },

  // Data: a day of ERA5 wind, keeping time with the clouds (scripts/prep_era5.py)
  wind: {
    visible: false, // in the Layers menu
    color: "#adebff",
    brightness: 1.6, // 0–10
    calmBrightness: 0.12, // 0–1, brightness in still air
    fullSpeed: 12, // m/s, 1–30, wind at full brightness
    night: 0.76, // 0–1, brightness on the night side
    count: 4000, // 0–40000, particles, spread over the screen
    speed: 0.35, // 0–2, degrees per second for each m/s, when the screen spans 2 Earth radii
    followZoom: 1, // 0–1.5, how much the speed follows the camera's height (1: the same on screen)
    trail: 2.75, // seconds, 0.1–4, how much of its path each trail shows
    lifetime: 5, // seconds, 1–15, a particle's life
    horizonThinning: 1, // 0–3, fewer particles where the ground is seen edge-on
    height: 0.0025, // Earth radii, 0–0.02
    antialias: 4, // samples per pixel, 0–8, smoothing the lines (0: off)
  },

  // Ocean surface currents, 10 Oct 2024 daily mean (scripts/prep_ocean.py): streams like the wind's
  currents: {
    visible: false, // in the Layers menu
    color: "#8f93ff",
    brightness: 1.6, // 0–10
    calmBrightness: 0.15, // 0–1, brightness in still water
    fullSpeed: 0.8, // m/s, 0.1–3, current at full brightness
    night: 0.76, // 0–1, brightness on the night side
    count: 4000, // 0–40000, particles, spread over the screen
    speed: 3.3, // 0–30, degrees per second for each m/s, when the screen spans 2 Earth radii
    followZoom: 1, // 0–1.5, how much the speed follows the camera's height (1: the same on screen)
    trail: 3.15, // seconds, 0.1–4, how much of its path each trail shows
    lifetime: 6, // seconds, 1–15, a particle's life
    horizonThinning: 1, // 0–3, fewer particles where the sea is seen edge-on
    height: 0.0005, // Earth radii, 0–0.02
    antialias: 4, // samples per pixel, 0–8, smoothing the lines (0: off)
  },

  // Phytoplankton: modelled surface chlorophyll, 10 Oct 2024 (scripts/prep_ocean.py)
  plankton: {
    visible: false, // in the Layers menu
    colormap: [[0, "#10173a"], [0.3, "#1b3a72"], [0.55, "#1f7d9f"], [0.75, "#3cc3c0"], [0.9, "#a6f2d8"], [1, "#f2fff8"]],
    reverseColormap: false,
    rampMin: 0.05, // mg/m³, 0.01–20
    rampMax: 7.24, // mg/m³, 0.01–20
    scale: "log",
    curve: [[0, 0], [0.2602, 0.7424], [1, 1]], // the custom scale's curve
    opacity: 1, // 0–1, how much the ramp's colour replaces the sea's
    brightness: 0.4, // 0–1, the ramp's colours as sea: 1 is as bright as white paper
    glow: 6.2, // 0–10, the blooms' own light
    night: 1.62, // 0–2, the glow on the night side, against the day's
    clarity: 0.72, // 0–1, how much the haze thins over it, so its colours read
  },

  // Wildfire hotspots: NASA FIRMS VIIRS, 22 Jun 2023 (scripts/prep_fires.py)
  fires: {
    visible: false, // in the Layers menu
    colormap: [[0, "#4a0600"], [0.3, "#b31b00"], [0.6, "#ff5a00"], [0.85, "#ffa53a"], [1, "#fff1c9"]],
    reverseColormap: false,
    rampMin: 1, // MW of fire radiative power, 0.1–1000
    rampMax: 878.1, // MW, 0.1–1000
    scale: "log",
    curve: [[0, 0], [1, 1]], // the custom scale's curve
    brightness: 4, // 0–40
    size: 1.5, // px, 0.5–12, a fire on the ramp's low end
    sizeByPower: 1.05, // 0–5, how much bigger the ramp's high end is
    day: 0.5, // 0–1, brightness on the day side
    flicker: 0.7,  // 0–1
    flickerSpeed: 2.9, // 0–10
  },

  borders: {
    visible: false,
    color: "#ffffff",
    opacity: 0.35, // 0–1
  },

  stars: {
    brightness: 0,   // 0–3
    count: 6155, // 0–8000
    size: 1.5, // px, 0.5–5
  },

  lens: {
    exposure: 0.55, // 0.1–4
    contrast: 1.2, // 0.5–1.6
    saturation: 1.05, // 0–2
    shadowTint: "#000205", // colour of black
    whiteTint: "#ffffff", // colour of white
    bloom: 0.16, // 0–1
    bloomThreshold: 0.9, // 0–4
    bloomSpread: 0.75, // 0–1
    bloomTint: "#ffffff", // colour of the glow (reddish for film halation)
    chromaticAberration: 0,       // 0–0.03, share of the screen: how far the colours smear at the corners
    dispersionSteps: 8, // 3–32, taps along the smear: more is smoother and slower
    vignette: 0,    // 0–1
    vignetteSoftness: 0.65, // 0.1–1
    grain: 0.018, // 0–0.15
    grainSize: 1, // px, 1–4, size of the grain's clumps
    grainColour: 0, // 0–1, 0 = grey grain, 1 = grain in colour
    softness: 0, // px, 0–4, blur of the whole picture
    weave: 0, // 0–0.005, share of the screen the frame wanders, like film in a projector gate
    flicker: 0, // 0–0.2, brightness change from one film frame to the next
    monochrome: 0, // 0–1, 1 = black and white
    monoFilter: "#ffffff", // colour of the filter for black and white (yellow or red darkens blue sky and sea)
    colourBleed: 0, // px, 0–16, colour trailing sideways, as on video tape
    smear: 0, // px, 0–24, the whole picture trailing sideways, as on an old TV camera tube
    scanLines: 0, // 0–1, how dark the gaps between TV lines are
    scanLineCount: 480, // 100–1080, TV lines down the screen
    tracking: 0, // 0–1, video tape jitter and a rolling band of snow
    dust: 0, // 0–1, specks and fibres on the film
    motionBlur: 0.02, // seconds the shutter stays open, 0–0.08
    motionBlurMax: 0.05, // 0–0.2, longest blur as a share of the screen
  },

  // Film looks: each replaces every lens setting above. "none" uses the lens's.
  film: {
    transition: 0.8, // seconds, 0–3, the blend from one look to the next
    onText: 0.685, // 0–1, how much of the look reaches the menu and title (1 = as strong as on the globe)
    look: "none", // none, kodak, sixteen, polaroid, technicolor, vhs or nasaTv: the menu's choice
    kodak: { // Apollo-era Ektachrome on a Hasselblad: deep blacks, rich blues, fine grain
      name: "One Small Step", // the name in the menu
      exposure: 0.68, // 0.1–4
      contrast: 1.5, // 0.5–1.6
      saturation: 1.52, // 0–2
      shadowTint: "#000309", // colour of black
      whiteTint: "#fff2e0", // colour of white
      bloom: 0.2, // 0–1
      bloomThreshold: 0.85, // 0–4
      bloomSpread: 0.6, // 0–1
      bloomTint: "#ffcf9a", // colour of the glow
      chromaticAberration: 0.002, // 0–0.03
      dispersionSteps: 6, // 3–32
      vignette: 0.6, // 0–1
      vignetteSoftness: 0.75, // 0.1–1
      grain: 0.05, // 0–0.15
      grainSize: 1.6, // px, 1–4
      grainColour: 0.5, // 0–1
      softness: 0.6, // px, 0–4
      weave: 0, // 0–0.005
      flicker: 0, // 0–0.2
      monochrome: 0, // 0–1
      monoFilter: "#ffffff", // filter colour
      colourBleed: 0, // px, 0–16
      smear: 0, // px, 0–24
      scanLines: 0, // 0–1
      scanLineCount: 480, // 100–1080
      tracking: 0, // 0–1
      dust: 0, // 0–1
      motionBlur: 0.02, // seconds, 0–0.08
      motionBlurMax: 0.05, // 0–0.2
    },
    sixteen: { // 16mm motion picture film: big grain, red halation, gate weave, flicker
      name: "Friendship 7", // the name in the menu
      exposure: 0.6, // 0.1–4
      contrast: 1.1, // 0.5–1.6
      saturation: 0.85, // 0–2
      shadowTint: "#0b0d0a", // colour of black
      whiteTint: "#f4ecd6", // colour of white
      bloom: 0.3, // 0–1
      bloomThreshold: 0.7, // 0–4
      bloomSpread: 0.85, // 0–1
      bloomTint: "#ff7a4a", // colour of the glow
      chromaticAberration: 0.006, // 0–0.03
      dispersionSteps: 8, // 3–32
      vignette: 0.6, // 0–1
      vignetteSoftness: 0.8, // 0.1–1
      grain: 0.09, // 0–0.15
      grainSize: 2.2, // px, 1–4
      grainColour: 0.6, // 0–1
      softness: 1.2, // px, 0–4
      weave: 0.0015, // 0–0.005
      flicker: 0.04, // 0–0.2
      monochrome: 0, // 0–1
      monoFilter: "#ffffff", // filter colour
      colourBleed: 0, // px, 0–16
      smear: 0, // px, 0–24
      scanLines: 0, // 0–1
      scanLineCount: 480, // 100–1080
      tracking: 0, // 0–1
      dust: 0, // 0–1
      motionBlur: 0.04, // seconds, 0–0.08
      motionBlurMax: 0.08, // 0–0.2
    },
    polaroid: { // instant film: soft, faded cyan blacks, warm highlights
      name: "Go for Orbit", // the name in the menu
      exposure: 0.7, // 0.1–4
      contrast: 0.85, // 0.5–1.6
      saturation: 0.8, // 0–2
      shadowTint: "#1a2226", // colour of black
      whiteTint: "#fff0cf", // colour of white
      bloom: 0.25, // 0–1
      bloomThreshold: 0.8, // 0–4
      bloomSpread: 0.9, // 0–1
      bloomTint: "#ffe0b0", // colour of the glow
      chromaticAberration: 0.004, // 0–0.03
      dispersionSteps: 6, // 3–32
      vignette: 0.55, // 0–1
      vignetteSoftness: 0.9, // 0.1–1
      grain: 0.035, // 0–0.15
      grainSize: 1.5, // px, 1–4
      grainColour: 0.3, // 0–1
      softness: 1.5, // px, 0–4
      weave: 0, // 0–0.005
      flicker: 0, // 0–0.2
      monochrome: 0, // 0–1
      monoFilter: "#ffffff", // filter colour
      colourBleed: 0, // px, 0–16
      smear: 0, // px, 0–24
      scanLines: 0, // 0–1
      scanLineCount: 480, // 100–1080
      tracking: 0, // 0–1
      dust: 0, // 0–1
      motionBlur: 0.02, // seconds, 0–0.08
      motionBlurMax: 0.05, // 0–0.2
    },
    technicolor: { // three-strip Technicolor, 1930s–50s: lush reds and cyans, dense blacks
      name: "The Right Stuff", // the name in the menu
      exposure: 0.62, // 0.1–4
      contrast: 1.4, // 0.5–1.6
      saturation: 1.75, // 0–2
      shadowTint: "#030205", // colour of black
      whiteTint: "#fff2dc", // colour of white
      bloom: 0.2, // 0–1
      bloomThreshold: 0.85, // 0–4
      bloomSpread: 0.75, // 0–1
      bloomTint: "#ffd6b0", // colour of the glow
      chromaticAberration: 0.002, // 0–0.03
      dispersionSteps: 6, // 3–32
      vignette: 0.5, // 0–1
      vignetteSoftness: 0.8, // 0.1–1
      grain: 0.035, // 0–0.15
      grainSize: 1.5, // px, 1–4
      grainColour: 0.3, // 0–1
      softness: 0.8, // px, 0–4
      weave: 0.0006, // 0–0.005
      flicker: 0.015, // 0–0.2
      monochrome: 0, // 0–1
      monoFilter: "#ffffff", // filter colour
      colourBleed: 0, // px, 0–16
      smear: 0, // px, 0–24
      scanLines: 0, // 0–1
      scanLineCount: 480, // 100–1080
      tracking: 0, // 0–1
      dust: 0, // 0–1
      motionBlur: 0.03, // seconds, 0–0.08
      motionBlurMax: 0.06, // 0–0.2
    },
    vhs: { // VHS camcorder: colour bleeding sideways, tape jitter, soft and bright
      name: "For All Mankind", // the name in the menu
      exposure: 0.66, // 0.1–4
      contrast: 1.05, // 0.5–1.6
      saturation: 1.25, // 0–2
      shadowTint: "#0a0710", // colour of black
      whiteTint: "#f6f2ff", // colour of white
      bloom: 0.3, // 0–1
      bloomThreshold: 0.7, // 0–4
      bloomSpread: 0.9, // 0–1
      bloomTint: "#ffffff", // colour of the glow
      chromaticAberration: 0.004, // 0–0.03
      dispersionSteps: 6, // 3–32
      vignette: 0.35, // 0–1
      vignetteSoftness: 0.9, // 0.1–1
      grain: 0.04, // 0–0.15
      grainSize: 1, // px, 1–4
      grainColour: 0.8, // 0–1
      softness: 1.4, // px, 0–4
      weave: 0, // 0–0.005
      flicker: 0.02, // 0–0.2
      monochrome: 0, // 0–1
      monoFilter: "#ffffff", // filter colour
      colourBleed: 7, // px, 0–16
      smear: 0, // px, 0–24
      scanLines: 0.15, // 0–1
      scanLineCount: 240, // 100–1080
      tracking: 0,    // 0–1
      dust: 0, // 0–1
      motionBlur: 0.04, // seconds, 0–0.08
      motionBlurMax: 0.08, // 0–0.2
    },
    nasaTv: { // Apollo 11's television: black and white, smeared highlights, scan lines
      name: "Reentry",                    // the name in the menu
      exposure: 0.55, // 0.1–4
      contrast: 1.5, // 0.5–1.6
      saturation: 1, // 0–2
      shadowTint: "#080808", // colour of black
      whiteTint: "#dde3ea", // colour of white
      bloom: 0.35, // 0–1
      bloomThreshold: 0.9, // 0–4
      bloomSpread: 0.9, // 0–1
      bloomTint: "#ffffff", // colour of the glow
      chromaticAberration: 0, // 0–0.03
      dispersionSteps: 6, // 3–32
      vignette: 0.45, // 0–1
      vignetteSoftness: 0.85, // 0.1–1
      grain: 0.06, // 0–0.15
      grainSize: 1.2, // px, 1–4
      grainColour: 0, // 0–1
      softness: 2, // px, 0–4
      weave: 0, // 0–0.005
      flicker: 0.05, // 0–0.2
      monochrome: 1, // 0–1
      monoFilter: "#ffffff", // filter colour
      colourBleed: 0, // px, 0–16
      smear: 10, // px, 0–24
      scanLines: 0.45, // 0–1
      scanLineCount: 320, // 100–1080
      tracking: 0,   // 0–1
      dust: 0, // 0–1
      motionBlur: 0.06, // seconds, 0–0.08
      motionBlurMax: 0.1, // 0–0.2
    },
  },

  performance: {
    maxPixelRatio: 2, // 1–3
    adaptive: true, // lower the resolution while frames run slow
    targetFps: 50, // frames per second, 24–60
    minScale: 0.5, // 0.3–1, lowest resolution share
    idleFps: 30, // frames per second while only the clouds move
    atmosphereSteps: 12, // 4–32
    motionBlurSteps: 8, // 4–24
    detailTextures: true, // load the detail: streamed map tiles, and 8k lights and clouds
    tileCache: 64, // 16–254, tiles kept in graphics memory per map (colour 1.4 MB each, relief and sea 0.7 MB)
    auroraSteps: 16, // 4–48, samples through the aurora
    tileSharpness: 0, // -2–1, the detail asked of the tiles: 0 = about a map pixel per screen pixel, lower loads less
    anisotropy: 8, // 1–16, sharpness at the globe's edge
  },
};
