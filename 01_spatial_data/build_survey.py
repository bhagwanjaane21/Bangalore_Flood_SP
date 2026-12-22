"""Build the offline terrain, survey candidates and QGIS project with QGIS Python."""
import json
from pathlib import Path
import math
import runpy
import zipfile
import numpy as np
from osgeo import gdal, osr
from qgis.core import (QgsApplication,QgsProject,QgsVectorLayer,QgsRasterLayer,QgsRectangle,QgsReferencedRectangle,QgsCoordinateReferenceSystem)
from qgis.PyQt.QtGui import QColor
from shapely.geometry import shape, mapping, Point
from shapely.strtree import STRtree

folder = Path(__file__).resolve().parent
web = folder.parent / '03_dashboard/operations'
app = QgsApplication([], False)
app.initQgis()
img = gdal.Open(str(folder/'terrain-source.png')).ReadAsArray().astype(float)
meters = img[0]*256 + img[1] + img[2]/256 - 32768
size = 40075016.68557849 / 4096
pixel = size / 256
left, top = -20037508.342789244 + 2931*size, 20037508.342789244 - 1898*size
raster = gdal.GetDriverByName('GTiff').Create(str(folder/'terrain.tif'),256,256,1,gdal.GDT_Float32,options=['COMPRESS=DEFLATE'])
raster.SetGeoTransform((left,pixel,0,top,0,-pixel))
srs=osr.SpatialReference(); srs.ImportFromEPSG(3857); raster.SetProjection(srs.ExportToWkt())
raster.GetRasterBand(1).WriteArray(meters); raster=None
shade=gdal.DEMProcessing(str(folder/'relief.png'),str(folder/'terrain.tif'),'hillshade',format='PNG',computeEdges=True)
shade=None
def lat(y): return math.degrees(math.atan(math.sinh(math.pi*(1-2*y/4096))))
def elevation(lon,latitude):
    x=(lon+180)/360*4096-2931; y=(1-math.asinh(math.tan(math.radians(latitude)))/math.pi)/2*4096-1898
    return round(float(meters[int(256*y),int(256*x)]))
osm=json.loads((web/'manyata-basemap.geojson').read_text(encoding='utf-8'))['features']
def save(name, features):
    (folder/name).write_text(json.dumps({'type':'FeatureCollection','features':features},ensure_ascii=False,separators=(',',':')),encoding='utf-8')
drains=[f for f in osm if f['properties']['kind']=='waterway']
streets=[f for f in osm if f['properties']['kind'] in ('street','main_road')]
save('waterways.geojson',drains); save('roads.geojson',streets)
runpy.run_path(str(folder/'build_approaches.py'), run_name='__main__')
river_shapes=[shape(f['geometry']) for f in drains]
tree=STRtree(river_shapes)
points={}
for f in streets:
    road=shape(f['geometry'])
    for i in tree.query(road):
        cross=road.intersection(river_shapes[int(i)])
        for pt in getattr(cross,'geoms',[cross]):
            if pt.geom_type!='Point' or not(77.602<pt.x<77.632 and 13.04<pt.y<13.067): continue
            key=round(pt.x,5),round(pt.y,5)
            points[key]={'type':'Feature','geometry':mapping(pt),'properties':{'site':f'{pt.x:.5f},{pt.y:.5f}','road':f['properties']['name'] or 'Unnamed road','status':'Mapped crossing; field check pending'}}
save('crossings.geojson',list(points.values()))
stations=json.loads((folder/'stream_checkpoints.geojson').read_text())['features']
meta={'bounds':[[lat(1899),2931/4096*360-180],[lat(1898),2932/4096*360-180]],'elevations':{f['properties']['id']:elevation(*f['geometry']['coordinates']) for f in stations},'crossings':len(points),'source':'https://registry.opendata.aws/terrain-tiles/'}
(folder/'survey.json').write_text(json.dumps(meta))
p=QgsProject.instance(); p.setFileName(str(folder/'Manyata.qgz')); p.setCrs(QgsCoordinateReferenceSystem('EPSG:4326'))
dem=QgsRasterLayer(str(folder/'terrain.tif'),'Terrain elevation (m)'); assert dem.isValid(); p.addMapLayer(dem)
for file,label,color in [('roads.geojson','Roads · OSM','#b3ac9e'),('rachenahalli-lake.geojson','Lake boundary · OSM','#77b8bc'),('waterways.geojson','Mapped waterways · OSM','#237696'),('approaches.geojson','Modeled approaches · access unverified','#a85b30'),('crossings.geojson','Survey candidates · geometric crossings','#d38c2a'),('stream_checkpoints.geojson','Proposed stations','#194f45')]:
    layer=QgsVectorLayer(str(folder/file),label,'ogr'); assert layer.isValid();layer.renderer().symbol().setColor(QColor(color));p.addMapLayer(layer)
p.viewSettings().setDefaultViewExtent(QgsReferencedRectangle(QgsRectangle(77.604,13.044,77.627,13.068),p.crs()));assert p.write()
p.clear();assert p.read(str(folder/'Manyata.qgz'));assert all(l.isValid() for l in p.mapLayers().values());print(meta, len(p.mapLayers()),flush=True)
with zipfile.ZipFile(folder/'Manyata-survey.zip','w',zipfile.ZIP_DEFLATED) as package:
    for filename in ('Manyata.qgz','terrain.tif','roads.geojson','rachenahalli-lake.geojson','waterways.geojson',
                     'crossings.geojson','approaches.geojson','stream_checkpoints.geojson','SURVEY.md','survey.json'):
        package.write(folder/filename, filename)
