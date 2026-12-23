import { resolve } from "node:path"
import { GeoBao } from "./index.ts"

const pos = {
  long: 126.978,
  lat: 37.5665,
}

if (import.meta.main) {
  const geobao = new GeoBao(resolve(import.meta.dir, "../data/geobao.sqlite"))
  const geo = geobao.reverseGeocode(
    {
      latitude: pos.lat,
      longitude: pos.long,
    },
    {
      lang: "ko",
    },
  )

  console.log(`위도: ${pos.lat}, 경도: ${pos.long}`)
  console.log(geo == null ? "없음" : `${geo.country}/${geo.city}`)
}
