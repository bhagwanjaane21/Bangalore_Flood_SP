"""Build two exercise approaches using connected vertices in the local OSM road extract."""
import heapq
import json
import math
from collections import defaultdict
from pathlib import Path

folder = Path(__file__).resolve().parent
roads = json.loads((folder / "roads.geojson").read_text(encoding="utf-8"))
gate_name = "Manyata Gate 4 Road"
graph = defaultdict(dict)
gate_nodes = set()
gate_segments = []

def length(a, b):
    return math.hypot((a[0] - b[0]) * 108470, (a[1] - b[1]) * 110620)

for road in roads["features"]:
    coords = [tuple(x) for x in road["geometry"]["coordinates"]]
    for a,b in zip(coords, coords[1:]):
        graph[a][b] = graph[b][a] = length(a,b)
    if road["properties"]["name"] == gate_name:
        gate_nodes.update(coords)
        gate_segments.extend(zip(coords, coords[1:]))

def nearest(point):
    return min(graph, key=lambda node: length(node,point))

def station_offset(segment):
    lon, lat = 77.61831, 13.04851
    a, b = segment
    x, y = (a[0]-lon)*108470, (a[1]-lat)*110620
    dx, dy = (b[0]-a[0])*108470, (b[1]-a[1])*110620
    fraction = max(0, min(1, -(x*dx+y*dy)/(dx*dx+dy*dy))) if dx or dy else 0
    return math.hypot(x+fraction*dx, y+fraction*dy)

def path(start, end, excluded):
    queue = [(0,start)]
    distance = {start:0}
    parent = {}
    while queue:
        cost, node = heapq.heappop(queue)
        if cost != distance[node]:
            continue
        if node == end:
            result = [end]
            while result[-1] != start:
                result.append(parent[result[-1]])
            return list(reversed(result)), cost
        for neighbor, weight in graph[node].items():
            if neighbor in excluded:
                continue
            updated = cost + weight
            if updated < distance.get(neighbor, math.inf):
                parent[neighbor] = node
                distance[neighbor] = updated
                heapq.heappush(queue,(updated,neighbor))
    raise ValueError("No connected approach in this road extract")

if __name__ == "__main__":
    start = nearest((77.6195,13.0562))
    finish = nearest((77.61655,13.05040))
    primary, direct_m = path(start,finish,set())
    alternate, detour_m = path(start,finish,gate_nodes)
    encounter = next(i for i,n in enumerate(primary) if n in gate_nodes)
    gate_distance = sum(length(a,b) for a,b in zip(primary[:encounter],primary[1:encounter+1]))
    print(start,finish, "distance",direct_m,detour_m,"before gate",gate_distance)
    result = {"gate_road":gate_name, "speed_kmh":12,
              "gate_minutes": max(1,math.ceil(gate_distance/200)),
              "station_to_named_road_m":round(min(map(station_offset, gate_segments)))}
    for key,nodes,meters in [("direct",primary,direct_m),("detour",alternate,detour_m)]:
        result[key] = {"path":[[lat,lon] for lon,lat in nodes], "length_m":round(meters),
                       "minutes":max(1,math.ceil(meters/200))}
    (folder/"approaches.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
    features = [{"type":"Feature","geometry":{"type":"LineString","coordinates":nodes},
                 "properties":{"approach":name,"access":"Unverified","length_m":result[name]["length_m"]}}
                for name,nodes in [("direct",primary),("detour",alternate)]]
    (folder/"approaches.geojson").write_text(json.dumps({"type":"FeatureCollection","features":features}),encoding="utf-8")
