// Everything that shapes the globe's look. Values are read when drawing, so
// the dev editor can change them live. Distances on the globe are in Earth
// radii unless a comment says otherwise.
export const CONFIG = {
  view: {
    mode: "globe", // globe or horizon, the view to start in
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
    zoom: 0.25, // 0–1, start view in the horizon view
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
  },

  sun: {
    time: "2026-06-21T15:30:00Z", // UTC
    dayOfYear: 270, // 1–365, the date the sun is set to (172 = 21 June, 355 = 21 December)
    visible: false, // the sun's disc in the sky (its glow in the air stays)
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

  clouds: {
    opacity: 0.53, // 0–1
    coverage: 0.16, // 0–0.6, higher thins the clouds out
    softness: 0.84, // 0.1–1
    brightness: 0.9, // 0–2
    color: "#ffffff",
    height: 0.0035, // Earth radii, 0–0.02
    shadow: 0.6, // 0–1, darkness of shadows on the surface
    relief: 1.6, // 0–5, strength of shading within the clouds
    driftSpeed: 0.02, // degrees per second, -0.5 to 0.5
  },

  night: {
    lightsColor: "#ffa24a",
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

  // Data
  weather: {
    show: "humidity", // humidity, temperature, wind or none: the menu's starting choice
  },

  humidity: {
    colormap: [[0, "#9efdff"], [0.4924, "#3296c8"], [1, "#2f0f3e"]],
    reverseColormap: true,
    rampMin: 0,  // kg/m², 0–80
    rampMax: 80, // kg/m², 0–80
    scale: "custom",
    curve: [[0, 0], [0.2484, 0.5076], [1, 1]],                   // the custom scale's curve
    opacity: 0.75, // 0–1
    transparentBelow: 0.3, // 0–1, place on the ramp where it fades out
    opaqueAbove: 0.9, // 0–1, place on the ramp where it's fully shown
    height: 0.004, // Earth radii, 0–0.02
    glow: 0.41, // 0–1, light of its own on the night side
  },

  temperature: {
    colormap: "cmocean/balance",
    reverseColormap: false,
    rampMin: -40, // °C, -70 to 50
    rampMax: 40, // °C, -70 to 50
    scale: "linear",
    curve: [[0, 0], [1, 1]], // the custom scale's curve
    opacity: 0.55, // 0–1
    transparentBelow: 0, // 0–1, place on the ramp where it fades out
    opaqueAbove: 0, // 0–1, place on the ramp where it's fully shown (0 and 0: shown everywhere)
    height: 0.0015, // Earth radii, 0–0.02
    glow: 0.3, // 0–1, light of its own on the night side
  },

  wind: {
    colormap: "scm/lajolla",
    reverseColormap: true,
    rampMin: 0, // m/s, 0–40
    rampMax: 25, // m/s, 0–40
    scale: "linear",
    curve: [[0, 0], [1, 1]], // the custom scale's curve
    opacity: 0.85, // 0–1
    transparentBelow: 0.25, // 0–1, place on the ramp where it fades out
    opaqueAbove: 0.75, // 0–1, place on the ramp where it's fully shown
    height: 0.002, // Earth radii, 0–0.02
    glow: 0.3, // 0–1, light of its own on the night side
  },

  playback: {
    playing: true,
    speed: 12.25, // model hours per second, 0.25–24
    sunFollowsData: false, // move the sun with the data's time
  },

  borders: {
    visible: true,
    color: "#ffffff",
    opacity: 0.35, // 0–1
  },

  stars: {
    brightness: 0,   // 0–3
    count: 2600, // 0–8000
    size: 1.5, // px, 0.5–5
  },

  lens: {
    exposure: 0.55, // 0.1–4
    contrast: 1.2, // 0.5–1.6
    saturation: 1.05, // 0–2
    shadowTint: "#000205", // colour of black
    bloom: 0.16, // 0–1
    bloomThreshold: 0.9, // 0–4
    bloomSpread: 0.75, // 0–1
    chromaticAberration: 0.0153,  // 0–0.03, share of the screen: how far the colours smear at the corners
    dispersionSteps: 8, // 3–32, taps along the smear: more is smoother and slower
    vignette: 0.35, // 0–1
    vignetteSoftness: 0.65, // 0.1–1
    grain: 0.018, // 0–0.15
    motionBlur: 0.02, // seconds the shutter stays open, 0–0.08
    motionBlurMax: 0.05, // 0–0.2, longest blur as a share of the screen
  },

  performance: {
    maxPixelRatio: 2, // 1–3
    adaptive: true, // lower the resolution while frames run slow
    targetFps: 50, // frames per second, 24–60
    minScale: 0.5, // 0.3–1, lowest resolution share
    idleFps: 30, // frames per second while only the clouds move
    atmosphereSteps: 12, // 4–32
    motionBlurSteps: 8, // 4–24
    detailTextures: true, // load the 16k tiles
    anisotropy: 8, // 1–16, sharpness at the globe's edge
  },
};
