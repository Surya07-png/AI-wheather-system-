# Mangaluru ward boundary provenance

## Asset

- File: `mangaluru-wards.geojson`
- Features: 60 polygon/MultiPolygon features, one per MCC ward
- Ward identifiers: `properties.wardNo` 1–60, `properties.wardName`, `properties.kgisWardCode`, `properties.kgisWardId`, `properties.lgdWardCode`
- CRS: CRS84 / WGS84 longitude–latitude (GeoJSON default)
- Validation: 60 unique ward numbers, 60 unique names, all rings closed, all coordinates finite, bounding box `74.784748,12.828695` to `74.923319,13.033630`

## Source

- Authority: Karnataka Geographic Information System (KGIS), Karnataka Space Technology Centre / KSRSAC.
- Download page: <https://kgis.ksrsac.in/kgis/downloads.aspx>
- Downloaded file: `2404_MANGALURU.zip` from <https://kgis.ksrsac.in/kgisdocuments/PDF_KML_SHP/Ward/Shapefiles/2404_MANGALURU.zip>
- Retrieved: 2026-12-18
- Source SHA-256: `A2120B07235D01DB0537004A6D5BD8F379F4248CE2DDC4458E47B0CCC5048864`
- KGIS town identifier: `2404 MANGALURU`, confirmed through the KGIS `BindDistrict_Urban` endpoint used by the official download UI.

## Conversion

The source Shapefile group (`2404_MANGALURU.shp/.shx/.dbf/.prj/.cpg/.sbn/.sbx`) declares UTM Zone 43N on WGS84:

```text
+proj=utm +zone=43 +datum=WGS84 +units=m +no_defs
```

Vertices were transformed to WGS84 longitude/latitude with `proj4` and rounded to 7 decimal places. No geometry was simplified or invented. The original DBF fields `KGISWardID`, `KGISWardCo`, `LGD_WardCo`, `KGISWardNo`, `KGISWardNa`, and `KGISTownCo` were preserved in each feature's properties.

## Status and limits

- Verified: the file is an official KGIS ward-boundary export for Mangaluru town code 2404, not a generated or simulated polygon set.
- Verified: it contains 60 uniquely numbered and uniquely named wards.
- Currency: the 60-ward list matches the current MCC 60-ward structure as represented by the KGIS download. Independent authoritative cross-checking was limited by inaccessible judicial/election sites; no conflicting ward list was found.
- Licensing: KGIS pages state the data was developed with Government of Karnataka budget and warn against misuse/leakage. Treat redistribution and commercial reuse as restricted. This project uses it only for an internal civic-prototype map and attributes KGIS / KSRSAC in the UI and this file.
- This asset represents boundaries only. Population, elevation, risk scores, complaints, and simulation state are application data and are **not** official KGIS attributes.

## Use in the application

`backend/src/services/geo/mccWards.ts` loads this file, validates it at startup, serves it to the map, and performs server-side point-in-polygon ward detection. The frontend must never be trusted to supply the authoritative ward for a new report.
