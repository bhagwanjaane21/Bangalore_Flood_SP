# Rachenahalli–Manyata corridor survey

Extract the entire ZIP to one directory and open Manyata.qgz in QGIS. All seven layers use relative paths. The project uses WGS84 for vector display and an EPSG:3857 elevation raster with heights in metres.

Roads and waterways are a cropped OpenStreetMap extract from https://api.openstreetmap.org/api/0.6/map?bbox=77.602,13.040,77.632,13.067 . The lake boundary comes from OSM relation 6041559 v2, edited 17 May 2025, https://www.openstreetmap.org/relation/6041559 . Map data © OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright . The 46 candidate crossings are derived from 2D road–waterway intersections in this coverage, including roads without a mapped name. Bridges, culvert conditions, drainage continuity, flow direction and flood history require independent inspection.

The three points are proposed project checkpoints. Positions, station thresholds and travel windows require field calibration. Outlet depth is a local measurement concept. A lake surface level requires a surveyed reference gauge.

Terrain is decoded in metres from the public Terrain Tiles Terrarium tile 12/2931/1898, https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/2931/1898.png . Sources and credits: Tilezen/Mapzen terrain, underlying elevation providers as documented at https://github.com/tilezen/joerd/blob/master/docs/attribution.md and https://registry.opendata.aws/terrain-tiles/ . This tile samples roughly 37 m per pixel on the ground. Use for corridor context. It cannot resolve road crowns, drain inverts or culvert dimensions.

BBMP drainage reference (awaiting layer access and reconciliation): https://data.opencity.in/dataset/1d0768dd-c964-48fc-bee0-087ec40ce926 . No agency or field verification is claimed.

The two modeled approaches use a shared-vertex graph from the local road extract. Start and destination are exercise points. The alternate excludes every vertex of the named Manyata Gate 4 Road. The graph treats edges as bidirectional and has no access or current road-condition information. The direct approach is 962 m, the alternate 2,605 m. Estimated times assume 12 km/h. The proposed Gate 4 sensor is about 630 m from the nearest mapped point on the named road. The model uses that sensor as a proxy pending verification by facilities.

Embassy REIT documents road inundation between L1 and N5 in October 2024. Field verification is needed to place the exact alignment on the corridor map. Source: https://www.embassyofficeparks.com/wp-content/uploads/2026/06/embassy_reit_esg_25-26.pdf .
