import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export {
  GeoBao,
  type GeoResult,
  type ReverseGeocodeOptions,
  type SqliteDatabase,
  type SqliteStatement,
} from "./lookup.ts"

if (import.meta.main) {
  const { GeoBao } = await import("./lookup.ts")
  const dbPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "data",
    "geobao.sqlite",
  )
  const geo = new GeoBao(dbPath)

  const samples: Array<[string, number, number]> = [
    ["Seoul", 126.978, 37.5665],
    ["Tokyo", 139.6917, 35.6895],
    ["New York", -74.006, 40.7128],
    ["London", -0.1276, 51.5072],
  ]

  for (const [label, lon, lat] of samples) {
    const result = geo.reverseGeocode(
      {
        latitude: lat,
        longitude: lon,
      },
      { lang: "ko" },
    )

    console.log(result == null ? "없음" : `${result.country}/${result.city}`)

    console.log(`${label} (${lon}, ${lat}) ->`, result)
  }

  geo.close()
}
