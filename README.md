# geobao-sqlite

> Baoooooooooooo

A simple global reverse geolocation finder backed by SQLite, supporting both **Bun** (`bun:sqlite`) and **Node.js** (`node:sqlite`, 22.5+).

## Install

```bash
bun add geobao-sqlite
# or
npm install geobao-sqlite
```

The published package bundles a default `data/geobao.sqlite` (`cities15000`, `ko` / `en` names).

## Example

```ts
import { GeoBao } from "geobao-sqlite"

const pos = {
  long: 126.978,
  lat: 37.5665,
}

const geobao = new GeoBao() // Uses the bundled data/geobao.sqlite
const geo = geobao.reverseGeocode(
  {
    latitude: pos.lat,
    longitude: pos.long,
  },
  {
    lang: "ko",
  },
)

console.log(`Latitude: ${pos.lat}, Longitude: ${pos.long}`)
console.log(geo == null ? "None" : `${geo.country}/${geo.city}`)

geobao.close()
```

### Custom DB path or instance

You can pass a custom SQLite file path or an existing `bun:sqlite` / `node:sqlite` instance:

```ts
// File path (auto-selects bun:sqlite on Bun, node:sqlite on Node.js)
const geobao = new GeoBao("./path/to/geobao.sqlite")

// bun:sqlite
import { Database } from "bun:sqlite"
const geobaoBun = new GeoBao(
  new Database("./data/geobao.sqlite", { readonly: true }),
)

// node:sqlite (Node 22.5+)
import { DatabaseSync } from "node:sqlite"
const geobaoNode = new GeoBao(
  new DatabaseSync("./data/geobao.sqlite", { readOnly: true }),
)
```

> When you pass an existing database instance, `geobao.close()` will not close it.

### Bundling with Bun (`bun build`)

When bundling, `new GeoBao()` cannot resolve `../data/geobao.sqlite` relative to the bundled output automatically. Import the exported DB file directly so Bun includes it in the bundle:

```ts
import { GeoBao } from "geobao-sqlite"
import dbPath from "geobao-sqlite/data/geobao.sqlite" with { type: "file" }

const geobao = new GeoBao(dbPath)
```

### Options (`reverseGeocode`)

| Option          | Type     | Description                                                                                           |
| --------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `lang`          | `string` | Preferred display language code (e.g. `"ko"`, `"en"`). Falls back to the default name if unavailable. |
| `maxDistanceKm` | `number` | Maximum allowed distance in km. Returns `null` if the nearest city is farther away.                   |

## Build your own database

```bash
# Default: cities15000, ko,en
bun run fetch

# Customize population threshold (500 | 1000 | 5000 | 15000) and languages
CITIES_DATASET=5000 ALT_LANGS=ko,en,ja bun run fetch
```

### Fetch database programmatically (Bun)

```ts
import { Database } from "bun:sqlite"
import { fetchGeobaoData } from "./src/fetch.ts"

const db = new Database("./data/geobao.sqlite")
const result = await fetchGeobaoData(db, {
  cities: 15000, // 500 | 1000 | 5000 | 15000
  langs: ["ko", "en", "ja"],
  // force: true,
})
console.log(result)
db.close()
```

## License & Attribution

### Code

This project's source code is licensed under the Apache License 2.0 (see `LICENSE`).

### Data

The generated SQLite database uses data from [GeoNames](https://www.geonames.org/)
(`https://download.geonames.org/export/dump/`), licensed under the
[Creative Commons Attribution 4.0 International License (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).

Modifications: Selected subsets (`cities500`–`cities15000`, `countryInfo.txt`, and filtered
`alternateNamesV2.txt` entries by language) are converted and indexed into SQLite format.

GeoNames data is provided "as is" without warranty or any representation of accuracy,
timeliness, or completeness.
