import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const MODULE_DIR =
  "dir" in import.meta && typeof import.meta.dir === "string"
    ? import.meta.dir
    : dirname(fileURLToPath(import.meta.url))
const DEFAULT_DB_PATH = join(MODULE_DIR, "..", "data", "geobao.sqlite")

export interface SqliteStatement {
  all(...params: unknown[]): unknown[]
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement
  close(): void
}

export interface ReverseGeocodeOptions {
  /** Preferred display language code (e.g. `"ko"`, `"en"`). Falls back to the default name when omitted or unavailable. */
  lang?: string
  /** Maximum allowed distance in kilometers. Returns `null` if the nearest city is farther away. */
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

function openDatabase(dbPath: string): SqliteDatabase {
  if ("Bun" in globalThis) {
    const { Database } = require("bun:sqlite") as {
      Database: new (
        path: string,
        opts?: { readonly?: boolean },
      ) => SqliteDatabase
    }
    return new Database(dbPath, { readonly: true })
  }

  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (
      path: string,
      opts?: { readOnly?: boolean },
    ) => SqliteDatabase
  }
  return new DatabaseSync(dbPath, { readOnly: true })
}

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
      LEFT JOIN alt_names ac ON ac.geoname_id = c.geoname_id AND ac.lang = ?
      LEFT JOIN alt_names an ON an.geoname_id = co.geoname_id AND an.lang = ?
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
  private readonly db: SqliteDatabase
  private readonly ownsDb: boolean
  private readonly stmtBoxDefault: SqliteStatement
  private readonly stmtBoxLang: SqliteStatement
  private readonly stmtWrapDefault: SqliteStatement
  private readonly stmtWrapLang: SqliteStatement
  private readonly stmtAllDefault: SqliteStatement
  private readonly stmtAllLang: SqliteStatement

  /**
   * Creates a new `GeoBao` lookup instance.
   * @param dbOrPath Path to the SQLite database file, or an existing `bun:sqlite` / `node:sqlite` database instance. Defaults to the bundled `data/geobao.sqlite`.
   */
  constructor(dbOrPath: string | SqliteDatabase = DEFAULT_DB_PATH) {
    if (typeof dbOrPath === "string") {
      this.db = openDatabase(dbOrPath)
      this.ownsDb = true
    } else {
      this.db = dbOrPath
      this.ownsDb = false
    }

    const baseDefault = buildSelectSQL(false)
    const baseLang = buildSelectSQL(true)
    const boxWhere = `WHERE c.lat BETWEEN ? AND ? AND c.lon BETWEEN ? AND ?`
    const wrapWhere = `WHERE c.lat BETWEEN ? AND ? AND (c.lon >= ? OR c.lon <= ?)`

    this.stmtBoxDefault = this.db.prepare(`${baseDefault} ${boxWhere}`)
    this.stmtBoxLang = this.db.prepare(`${baseLang} ${boxWhere}`)
    this.stmtWrapDefault = this.db.prepare(`${baseDefault} ${wrapWhere}`)
    this.stmtWrapLang = this.db.prepare(`${baseLang} ${wrapWhere}`)
    this.stmtAllDefault = this.db.prepare(baseDefault)
    this.stmtAllLang = this.db.prepare(baseLang)
  }

  /**
   * Returns the nearest city and country for the given longitude and latitude.
   */
  reverseGeocode(
    loc: { longitude: number; latitude: number },
    options: ReverseGeocodeOptions = {},
  ): GeoResult | null {
    const { longitude, latitude } = loc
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
        candidates = (
          lang
            ? this.stmtBoxLang.all(lang, lang, minLat, maxLat, -180, 180)
            : this.stmtBoxDefault.all(minLat, maxLat, -180, 180)
        ) as CityRow[]
      } else {
        const minLon = lon - deltaLon
        const maxLon = lon + deltaLon

        if (minLon < -180) {
          candidates = (
            lang
              ? this.stmtWrapLang.all(
                  lang,
                  lang,
                  minLat,
                  maxLat,
                  minLon + 360,
                  maxLon,
                )
              : this.stmtWrapDefault.all(minLat, maxLat, minLon + 360, maxLon)
          ) as CityRow[]
        } else if (maxLon > 180) {
          candidates = (
            lang
              ? this.stmtWrapLang.all(
                  lang,
                  lang,
                  minLat,
                  maxLat,
                  minLon,
                  maxLon - 360,
                )
              : this.stmtWrapDefault.all(minLat, maxLat, minLon, maxLon - 360)
          ) as CityRow[]
        } else {
          candidates = (
            lang
              ? this.stmtBoxLang.all(lang, lang, minLat, maxLat, minLon, maxLon)
              : this.stmtBoxDefault.all(minLat, maxLat, minLon, maxLon)
          ) as CityRow[]
        }
      }

      if (candidates.length > 0) break
    }

    if (candidates.length === 0) {
      candidates = (
        lang ? this.stmtAllLang.all(lang, lang) : this.stmtAllDefault.all()
      ) as CityRow[]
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
    if (this.ownsDb) {
      this.db.close()
    }
  }
}
