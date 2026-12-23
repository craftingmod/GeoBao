import { Database } from "bun:sqlite"
import { copyFile, mkdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"

const GEONAMES_BASE = "https://download.geonames.org/export/dump"

const CITIES_URL = `${GEONAMES_BASE}/cities15000.zip`
const ALT_NAMES_URL = `${GEONAMES_BASE}/alternateNamesV2.zip`
const COUNTRY_INFO_URL = `${GEONAMES_BASE}/countryInfo.txt`

const CACHE_DIR = join(import.meta.dir, "..", ".cache", "geonames")
const DATA_DIR = join(import.meta.dir, "..", "data")
const DB_PATH = join(DATA_DIR, "geobao.sqlite")
const TMP_DB_PATH = `${DB_PATH}.tmp`

// ALT_LANGS 환경변수로 포함할 언어 코드 조정 가능 (예: ALT_LANGS=ko,en,ja)
const TARGET_LANGS = new Set(
  (process.env.ALT_LANGS ?? "ko,en")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
)

const FORCE_DOWNLOAD = process.argv.includes("--force")

async function downloadFile(url: string, dest: string): Promise<void> {
  const file = Bun.file(dest)
  if (!FORCE_DOWNLOAD && (await file.exists())) {
    console.log(`[skip] cached: ${dest}`)
    return
  }

  console.log(`[download] ${url}`)
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(
      `Failed to download ${url}: ${res.status} ${res.statusText}`,
    )
  }

  await Bun.write(dest, res)
  const sizeMB = ((await Bun.file(dest).size) / 1024 / 1024).toFixed(1)
  console.log(`[done] ${dest} (${sizeMB} MB)`)
}

async function getZipEntrySize(
  zipPath: string,
  entryName: string,
): Promise<number | null> {
  const proc = Bun.spawn(["tar", "-tvf", zipPath, entryName], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const output = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0) return null

  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/\s+/)
    const sizeStr = parts[4]
    if (sizeStr && /^\d+$/.test(sizeStr)) {
      return Number.parseInt(sizeStr, 10)
    }
  }
  return null
}

async function extractZip(
  zipPath: string,
  expectedFile: string,
  entryName: string,
): Promise<void> {
  const file = Bun.file(expectedFile)
  if (!FORCE_DOWNLOAD && (await file.exists())) {
    const expectedSize = await getZipEntrySize(zipPath, entryName)
    if (expectedSize !== null && file.size === expectedSize) {
      console.log(`[skip] extracted: ${expectedFile}`)
      return
    }
    console.log(
      `[re-extract] incomplete file: ${expectedFile} (${file.size} / ${expectedSize ?? "unknown"} bytes)`,
    )
    await rm(expectedFile, { force: true })
  }

  console.log(`[extract] ${zipPath}`)
  const zipFile = new Bun.Archive(Bun.file(zipPath))
  const extractedFiles = await zipFile.extract(CACHE_DIR)

  if (extractedFiles === 0) {
    await rm(expectedFile, { force: true })
    throw new Error(`Failed to extract ${zipPath}.`)
  }

  const expectedSize = await getZipEntrySize(zipPath, entryName)
  const actualSize = Bun.file(expectedFile).size
  if (expectedSize !== null && actualSize !== expectedSize) {
    await rm(expectedFile, { force: true })
    throw new Error(
      `Extracted size mismatch for ${expectedFile}: got ${actualSize}, expected ${expectedSize}`,
    )
  }
}

async function* readLines(filePath: string): AsyncGenerator<string> {
  const stream = Bun.file(filePath).stream()
  const decoder = new TextDecoder("utf-8")
  let remainder = ""

  for await (const chunk of stream) {
    remainder += decoder.decode(chunk, { stream: true })
    let newlineIndex: number
    while ((newlineIndex = remainder.indexOf("\n")) !== -1) {
      const line = remainder.slice(0, newlineIndex)
      remainder = remainder.slice(newlineIndex + 1)
      yield line.endsWith("\r") ? line.slice(0, -1) : line
    }
  }

  remainder += decoder.decode()
  if (remainder.length > 0) {
    yield remainder.endsWith("\r") ? remainder.slice(0, -1) : remainder
  }
}

function initSchema(db: Database): void {
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -65536;

    CREATE TABLE countries (
      code TEXT PRIMARY KEY,
      geoname_id INTEGER,
      name TEXT NOT NULL
    );

    CREATE TABLE cities (
      geoname_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      ascii_name TEXT NOT NULL,
      country_code TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      population INTEGER NOT NULL
    );

    CREATE TABLE alt_names (
      geoname_id INTEGER NOT NULL,
      lang TEXT NOT NULL,
      name TEXT NOT NULL,
      PRIMARY KEY (geoname_id, lang)
    );
  `)
}

async function importCountries(
  db: Database,
  countryInfoPath: string,
): Promise<Set<number>> {
  const geonameIds = new Set<number>()
  const insert = db.prepare(
    "INSERT OR REPLACE INTO countries (code, geoname_id, name) VALUES (?, ?, ?)",
  )

  const tx = db.transaction((rows: Array<[string, number | null, string]>) => {
    for (const [code, geonameId, name] of rows) {
      insert.run(code, geonameId, name)
    }
  })

  const rows: Array<[string, number | null, string]> = []
  for await (const line of readLines(countryInfoPath)) {
    if (!line || line.startsWith("#")) continue
    const cols = line.split("\t")
    const code = cols[0]
    const name = cols[4]
    const rawId = cols[16]
    if (!code || !name) continue

    const geonameId = rawId ? Number.parseInt(rawId, 10) : null
    const validId =
      geonameId !== null && Number.isFinite(geonameId) ? geonameId : null
    if (validId !== null) geonameIds.add(validId)
    rows.push([code, validId, name])
  }

  tx(rows)
  console.log(`[db] countries inserted: ${rows.length}`)
  return geonameIds
}

async function importCities(
  db: Database,
  citiesPath: string,
): Promise<Set<number>> {
  const geonameIds = new Set<number>()
  const insert = db.prepare(`
    INSERT OR REPLACE INTO cities
      (geoname_id, name, ascii_name, country_code, lat, lon, population)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  const batchSize = 5000
  let batch: Array<[number, string, string, string, number, number, number]> =
    []
  let total = 0

  const flush = db.transaction(
    (rows: Array<[number, string, string, string, number, number, number]>) => {
      for (const row of rows) {
        insert.run(...row)
      }
    },
  )

  for await (const line of readLines(citiesPath)) {
    if (!line) continue
    const cols = line.split("\t")
    const rawId = cols[0]
    const name = cols[1]
    const asciiName = cols[2] ?? name
    const rawLat = cols[4]
    const rawLon = cols[5]
    const countryCode = cols[8]
    const rawPop = cols[14]

    if (!rawId || !name || !asciiName || !rawLat || !rawLon || !countryCode)
      continue

    const geonameId = Number.parseInt(rawId, 10)
    const lat = Number.parseFloat(rawLat)
    const lon = Number.parseFloat(rawLon)
    const population = rawPop ? Number.parseInt(rawPop, 10) : 0

    if (
      !Number.isFinite(geonameId) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon)
    ) {
      continue
    }

    geonameIds.add(geonameId)
    batch.push([
      geonameId,
      name,
      asciiName,
      countryCode,
      lat,
      lon,
      Number.isFinite(population) ? population : 0,
    ])
    total++

    if (batch.length >= batchSize) {
      flush(batch)
      batch = []
    }
  }

  if (batch.length > 0) flush(batch)
  console.log(`[db] cities inserted: ${total}`)
  return geonameIds
}

async function importAltNames(
  db: Database,
  altNamesPath: string,
  targetIds: Set<number>,
): Promise<void> {
  if (TARGET_LANGS.size === 0) {
    console.log("[skip] alt_names (no languages selected)")
    return
  }

  console.log(
    `[db] scanning alternateNamesV2.txt for langs: ${[...TARGET_LANGS].join(", ")}`,
  )

  // geonameId -> lang -> { name, score }
  // score: preferred(2) > short(1) > normal(0)
  const bestNames = new Map<
    string,
    { geonameId: number; lang: string; name: string; score: number }
  >()

  let scanned = 0
  for await (const line of readLines(altNamesPath)) {
    scanned++
    if (scanned % 2_000_000 === 0) {
      console.log(
        `  ... scanned ${(scanned / 1_000_000).toFixed(0)}M rows (matched: ${bestNames.size})`,
      )
    }
    if (!line) continue

    const cols = line.split("\t")
    const rawId = cols[1]
    const lang = cols[2]
    const altName = cols[3]

    if (!rawId || !lang || !altName || !TARGET_LANGS.has(lang)) continue

    const geonameId = Number.parseInt(rawId, 10)
    if (!targetIds.has(geonameId)) continue

    const isPreferred = cols[4] === "1"
    const isShort = cols[5] === "1"
    const isColloquial = cols[6] === "1"
    const isHistoric = cols[7] === "1"

    if (isHistoric || isColloquial) continue

    const score = (isPreferred ? 2 : 0) + (isShort ? 1 : 0)
    const key = `${geonameId}:${lang}`
    const prev = bestNames.get(key)

    if (!prev || score > prev.score) {
      bestNames.set(key, { geonameId, lang, name: altName, score })
    }
  }

  const insert = db.prepare(
    "INSERT OR REPLACE INTO alt_names (geoname_id, lang, name) VALUES (?, ?, ?)",
  )
  const insertAll = db.transaction(() => {
    for (const entry of bestNames.values()) {
      insert.run(entry.geonameId, entry.lang, entry.name)
    }
  })
  insertAll()

  console.log(
    `[db] alt_names inserted: ${bestNames.size} (scanned ${scanned.toLocaleString()} rows)`,
  )
}

async function main(): Promise<void> {
  const startedAt = performance.now()

  await mkdir(CACHE_DIR, { recursive: true })
  await mkdir(DATA_DIR, { recursive: true })

  const citiesZip = join(CACHE_DIR, "cities15000.zip")
  const citiesTxt = join(CACHE_DIR, "cities15000.txt")
  const altNamesZip = join(CACHE_DIR, "alternateNamesV2.zip")
  const altNamesTxt = join(CACHE_DIR, "alternateNamesV2.txt")
  const countryInfoTxt = join(CACHE_DIR, "countryInfo.txt")

  await Promise.all([
    downloadFile(CITIES_URL, citiesZip),
    downloadFile(COUNTRY_INFO_URL, countryInfoTxt),
    downloadFile(ALT_NAMES_URL, altNamesZip),
  ])

  await Promise.all([
    extractZip(citiesZip, citiesTxt, "cities15000.txt"),
    extractZip(altNamesZip, altNamesTxt, "alternateNamesV2.txt"),
  ])

  await rm(TMP_DB_PATH, { force: true })
  const db = new Database(":memory:")

  try {
    initSchema(db)

    const countryIds = await importCountries(db, countryInfoTxt)
    const cityIds = await importCities(db, citiesTxt)

    const targetIds = new Set<number>(cityIds)
    for (const id of countryIds) targetIds.add(id)

    await importAltNames(db, altNamesTxt, targetIds)

    console.log("[db] creating indexes and optimizing...")
    db.run(`
      CREATE INDEX idx_cities_lat_lon ON cities(lat, lon);
      CREATE INDEX idx_countries_geoname_id ON countries(geoname_id);
      VACUUM;
    `)

    await rm(DB_PATH, { force: true })
    await Bun.write(DB_PATH, db.serialize())
  } finally {
    db.close()
  }

  const sizeMB = ((await Bun.file(DB_PATH).size) / 1024 / 1024).toFixed(2)
  const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(1)
  console.log(`[ready] ${DB_PATH} (${sizeMB} MB) built in ${elapsedSec}s`)
}

await main()
