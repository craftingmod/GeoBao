export {
  DEFAULT_DB_PATH,
  GeoBao,
  type GeoResult,
  type ReverseGeocodeOptions,
} from "./lookup.ts"

if (import.meta.main) {
  const { GeoBao } = await import("./lookup.ts")
  const geo = new GeoBao()

  const samples: Array<[string, number, number]> = [
    ["Seoul", 126.978, 37.5665],
    ["Tokyo", 139.6917, 35.6895],
    ["New York", -74.006, 40.7128],
    ["London", -0.1276, 51.5072],
  ]

  for (const [label, lon, lat] of samples) {
    const result = geo.reverseGeocode(lon, lat, { lang: "ko" })
    console.log(`${label} (${lon}, ${lat}) ->`, result)
  }

  geo.close()
}
