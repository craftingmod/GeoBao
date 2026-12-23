import { Database } from "bun:sqlite"
import { join } from "node:path"

export const DEFAULT_DB_PATH = join(
  import.meta.dir,
  "..",
  "data",
  "geobao.sqlite",
)

export interface ReverseGeocodeOptions {
  /** 다국어 표시 이름 (예: "ko", "en"). 미지정 또는 없으면 기본 이름 사용 */
  lang?: string
  /** 최대 허용 거리(km). 초과하면 null 반환 */
  maxDistanceKm?: number
}

export interface GeoResult {
  geonameId: number
  city: string
  country: string
  countryCode: string
  lat: number
  lon: number
  population: number
  distanceKm: number
}

interface CityRow {
  geoname_id: number
  city_name: string
  country_name: string
  country_code: string
  lat: number
  lon: number
  population: number
}

const EARTH_RADIUS_KM = 6371
const DEG_TO_RAD = Math.PI / 180
const EXPAND_STEPS_DEG = [0.5, 2, 5, 15, 45]

function haversineKm(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD
  const dLon = (lon2 - lon1) * DEG_TO_RAD
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return EARTH_RADIUS_KM * c
}

function normalizeLon(lon: number): number {
  let normalized = ((((lon + 180) % 360) + 360) % 360) - 180
  if (normalized === -180 && lon > 0) normalized = 180
  return normalized
}

function buildSelectSQL(withLang: boolean): string {
  if (withLang) {
    return `
      SELECT
        c.geoname_id,
        COALESCE(ac.name, c.name) AS city_name,
        COALESCE(an.name, co.name, c.country_code) AS country_name,
        c.country_code,
        c.lat,
        c.lon,
        c.population
      FROM cities c
      LEFT JOIN countries co ON co.code = c.country_code
      LEFT JOIN alt_names ac ON ac.geoname_id = c.geoname_id AND ac.lang = $lang
      LEFT JOIN alt_names an ON an.geoname_id = co.geoname_id AND an.lang = $lang
    `
  }

  return `
    SELECT
      c.geoname_id,
      c.name AS city_name,
      COALESCE(co.name, c.country_code) AS country_name,
      c.country_code,
      c.lat,
      c.lon,
      c.population
    FROM cities c
    LEFT JOIN countries co ON co.code = c.country_code
  `
}

export class GeoBao {
  private readonly db: Database
  private readonly stmtBoxDefault
  private readonly stmtBoxLang
  private readonly stmtWrapDefault
  private readonly stmtWrapLang
  private readonly stmtAllDefault
  private readonly stmtAllLang

  constructor(dbPath: string = DEFAULT_DB_PATH) {
    this.db = new Database(dbPath, { readonly: true })

    const baseDefault = buildSelectSQL(false)
    const baseLang = buildSelectSQL(true)
    const boxWhere = `WHERE c.lat BETWEEN $minLat AND $maxLat AND c.lon BETWEEN $minLon AND $maxLon`
    const wrapWhere = `WHERE c.lat BETWEEN $minLat AND $maxLat AND (c.lon >= $minLon OR c.lon <= $maxLon)`

    this.stmtBoxDefault = this.db.prepare<
      CityRow,
      { $minLat: number; $maxLat: number; $minLon: number; $maxLon: number }
    >(`${baseDefault} ${boxWhere}`)
    this.stmtBoxLang = this.db.prepare<
      CityRow,
      {
        $lang: string
        $minLat: number
        $maxLat: number
        $minLon: number
        $maxLon: number
      }
    >(`${baseLang} ${boxWhere}`)
    this.stmtWrapDefault = this.db.prepare<
      CityRow,
      { $minLat: number; $maxLat: number; $minLon: number; $maxLon: number }
    >(`${baseDefault} ${wrapWhere}`)
    this.stmtWrapLang = this.db.prepare<
      CityRow,
      {
        $lang: string
        $minLat: number
        $maxLat: number
        $minLon: number
        $maxLon: number
      }
    >(`${baseLang} ${wrapWhere}`)
    this.stmtAllDefault = this.db.prepare<CityRow, []>(baseDefault)
    this.stmtAllLang = this.db.prepare<CityRow, { $lang: string }>(baseLang)
  }

  /**
   * 경도(longitude), 위도(latitude)로 가장 가까운 도시와 국가 이름을 반환합니다.
   */
  reverseGeocode(
    longitude: number,
    latitude: number,
    options: ReverseGeocodeOptions = {},
  ): GeoResult | null {
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
      throw new RangeError("longitude and latitude must be finite numbers")
    }
    if (latitude < -90 || latitude > 90) {
      throw new RangeError("latitude must be between -90 and 90")
    }

    const lon = normalizeLon(longitude)
    const lat = latitude
    const lang = options.lang

    let candidates: CityRow[] = []

    for (const deltaLat of EXPAND_STEPS_DEG) {
      const minLat = Math.max(-90, lat - deltaLat)
      const maxLat = Math.min(90, lat + deltaLat)
      const cosLat = Math.max(0.01, Math.cos(lat * DEG_TO_RAD))
      const deltaLon = Math.min(180, deltaLat / cosLat)

      if (deltaLon >= 180) {
        candidates = lang
          ? this.stmtBoxLang.all({
              $lang: lang,
              $minLat: minLat,
              $maxLat: maxLat,
              $minLon: -180,
              $maxLon: 180,
            })
          : this.stmtBoxDefault.all({
              $minLat: minLat,
              $maxLat: maxLat,
              $minLon: -180,
              $maxLon: 180,
            })
      } else {
        const minLon = lon - deltaLon
        const maxLon = lon + deltaLon

        if (minLon < -180) {
          candidates = lang
            ? this.stmtWrapLang.all({
                $lang: lang,
                $minLat: minLat,
                $maxLat: maxLat,
                $minLon: minLon + 360,
                $maxLon: maxLon,
              })
            : this.stmtWrapDefault.all({
                $minLat: minLat,
                $maxLat: maxLat,
                $minLon: minLon + 360,
                $maxLon: maxLon,
              })
        } else if (maxLon > 180) {
          candidates = lang
            ? this.stmtWrapLang.all({
                $lang: lang,
                $minLat: minLat,
                $maxLat: maxLat,
                $minLon: minLon,
                $maxLon: maxLon - 360,
              })
            : this.stmtWrapDefault.all({
                $minLat: minLat,
                $maxLat: maxLat,
                $minLon: minLon,
                $maxLon: maxLon - 360,
              })
        } else {
          candidates = lang
            ? this.stmtBoxLang.all({
                $lang: lang,
                $minLat: minLat,
                $maxLat: maxLat,
                $minLon: minLon,
                $maxLon: maxLon,
              })
            : this.stmtBoxDefault.all({
                $minLat: minLat,
                $maxLat: maxLat,
                $minLon: minLon,
                $maxLon: maxLon,
              })
        }
      }

      if (candidates.length > 0) break
    }

    if (candidates.length === 0) {
      candidates = lang
        ? this.stmtAllLang.all({ $lang: lang })
        : this.stmtAllDefault.all()
    }

    let best: CityRow | null = null
    let bestDistance = Number.POSITIVE_INFINITY

    for (const row of candidates) {
      const dist = haversineKm(lon, lat, row.lon, row.lat)
      if (dist < bestDistance) {
        bestDistance = dist
        best = row
      }
    }

    if (!best) return null
    if (
      options.maxDistanceKm !== undefined &&
      bestDistance > options.maxDistanceKm
    ) {
      return null
    }

    return {
      geonameId: best.geoname_id,
      city: best.city_name,
      country: best.country_name,
      countryCode: best.country_code,
      lat: best.lat,
      lon: best.lon,
      population: best.population,
      distanceKm: Math.round(bestDistance * 100) / 100,
    }
  }

  close(): void {
    this.db.close()
  }
}
