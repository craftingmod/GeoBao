# geobao

> Baoooooooooooo

A simple global geolocation finder as SQLite

## Example

```ts
import { GeoBao } from "geobao-sqlite"

const pos = {
  long: 126.978,
  lat: 37.5665,
}

if (import.meta.main) {
  const geobao = new GeoBao("./data/geobao.sqlite"))
  const geo = geobao.reverseGeocode({
    latitude: pos.lat,
    longitude: pos.long,
  }, {
    lang: "en",
  })

  console.log(`Latitude: ${pos.lat}, Longtitude: ${pos.long}`)
  console.log(geo == null ? "None" : `${geo.country}/${geo.city}`)
}
```

### Fetch database manually
```ts
import { Database } from "bun:sqlite"
import { fetchGeobaoData } from "./src/fetch.ts"

const db = new Database("./data/geobao.sqlite")
const result = await fetchGeobaoData(db, {
  langs: ["ko", "en", "ja"],
  // force: true,
})
console.log(result)
db.close()
```

## License & Attribution

### Code
This project's source code is licensed under the Apache Common 2.0 License (see `LICENSE`).

### Data
The generated SQLite database uses data from [GeoNames](https://www.geonames.org/)
(`https://download.geonames.org/export/dump/`), licensed under the
[Creative Commons Attribution 4.0 International License (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).

Modifications: Selected subsets (`cities500`–`cities15000`, `countryInfo.txt`, and filtered
`alternateNamesV2.txt` entries by language) are converted and indexed into SQLite format.

GeoNames data is provided "as is" without warranty or any representation of accuracy,
timeliness, or completeness.