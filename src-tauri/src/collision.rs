use parry3d_f64::{
    bounding_volume::Aabb,
    na::{Isometry3, Point3, Quaternion, Translation3, UnitQuaternion, Vector3},
    query::{visitors::RayIntersectionsVisitor, PointQuery, Ray, RayCast},
    shape::{TriMesh, Triangle},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::ipc::{InvokeBody, Request};

const TOLERANCE: f64 = 0.05;
const MESH_BUDGET: usize = 160 * 1024 * 1024;
const KEY_SIZE: usize = 64;

type Point = Point3<f64>;
type Vector = Vector3<f64>;
type Pose = Isometry3<f64>;

struct Shape {
    mesh: TriMesh,
    estimated_bytes: usize,
}

impl Shape {
    fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        if bytes.is_empty() || bytes.len() % 36 != 0 || bytes.len() > 36_000_000 {
            return Err("网格数据大小无效".into());
        }
        let mut vertices = Vec::with_capacity(bytes.len() / 12);
        for chunk in bytes.chunks_exact(12) {
            let component = |i| f32::from_le_bytes(chunk[i..i + 4].try_into().unwrap()) as f64;
            let vertex = Point::new(component(0), component(4), component(8));
            if !vertex.coords.iter().all(|v| v.is_finite()) {
                return Err("网格包含无效坐标".into());
            }
            vertices.push(vertex);
        }
        let triangles: Vec<_> = (0..vertices.len() as u32)
            .step_by(3)
            .map(|i| [i, i + 1, i + 2])
            .collect();
        let estimated_bytes = vertices.len() * std::mem::size_of::<Point>() + triangles.len() * 96;
        Ok(Self {
            mesh: TriMesh::new(vertices, triangles),
            estimated_bytes,
        })
    }

    fn inside(&self, point: &Point) -> bool {
        let bounds = self.mesh.local_aabb();
        if (0..3).any(|i| point[i] < bounds.mins[i] || point[i] > bounds.maxs[i]) {
            return false;
        }
        if self
            .mesh
            .project_local_point_with_max_dist(point, false, TOLERANCE)
            .is_some_and(|p| (p.point - point).norm_squared() <= TOLERANCE * TOLERANCE)
        {
            return false;
        }
        let mut votes = 0;
        let mut distances = Vec::new();
        for (index, direction) in ray_directions().iter().enumerate() {
            let ray = Ray::new(*point, *direction);
            distances.clear();
            self.mesh
                .qbvh()
                .traverse_depth_first(&mut RayIntersectionsVisitor::new(
                    &ray,
                    f64::MAX,
                    &mut |triangle| {
                        if let Some(hit) =
                            self.mesh
                                .triangle(*triangle)
                                .cast_local_ray(&ray, f64::MAX, false)
                        {
                            if hit >= TOLERANCE {
                                distances.push(hit);
                            }
                        }
                        true
                    },
                ));
            distances.sort_unstable_by(f64::total_cmp);
            let mut hits = 0;
            let mut last = f64::NEG_INFINITY;
            for &distance in &distances {
                if distance - last > 1e-5 {
                    hits += 1;
                    last = distance;
                }
            }
            votes += hits % 2;
            if votes >= 5 {
                return true;
            }
            if votes + 5 - index < 5 {
                return false;
            }
        }
        false
    }
}

fn ray_directions() -> &'static [Vector; 6] {
    static DIRECTIONS: std::sync::OnceLock<[Vector; 6]> = std::sync::OnceLock::new();
    DIRECTIONS.get_or_init(|| {
        let a = Vector::new(1., 0.371, 0.127).normalize();
        let b = Vector::new(0.197, 1., 0.493).normalize();
        let c = Vector::new(0.413, 0.233, 1.).normalize();
        [a, -a, b, -b, c, -c]
    })
}

#[derive(Default)]
pub struct Cache(Mutex<MeshCache>);

#[derive(Default)]
struct MeshCache {
    shapes: HashMap<String, Arc<Shape>>,
    order: VecDeque<String>,
    bytes: usize,
}

impl MeshCache {
    fn touch(&mut self, key: &str) {
        self.order.retain(|entry| entry != key);
        self.order.push_back(key.into());
    }

    fn insert(&mut self, key: String, shape: Shape) -> Result<(), String> {
        if shape.estimated_bytes > MESH_BUDGET {
            return Err("单个网格超过本机缓存容量".into());
        }
        while self.bytes + shape.estimated_bytes > MESH_BUDGET {
            let oldest = self.order.pop_front().ok_or("无法腾出网格缓存")?;
            if let Some(removed) = self.shapes.remove(&oldest) {
                self.bytes -= removed.estimated_bytes;
            }
        }
        self.bytes += shape.estimated_bytes;
        self.touch(&key);
        self.shapes.insert(key, Arc::new(shape));
        Ok(())
    }
}

#[tauri::command]
pub fn missing_collision_meshes(
    keys: Vec<String>,
    cache: tauri::State<'_, Cache>,
) -> Result<Vec<String>, String> {
    let mut cache = cache.0.lock().map_err(|_| "无法读取本机网格缓存")?;
    let mut missing = Vec::new();
    for key in keys {
        if cache.shapes.contains_key(&key) {
            cache.touch(&key);
        } else {
            missing.push(key);
        }
    }
    Ok(missing)
}

#[tauri::command]
pub async fn register_collision_mesh(
    request: Request<'_>,
    cache: tauri::State<'_, Cache>,
) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("需要二进制网格数据".into());
    };
    let (key, vertices) = bytes.split_at_checked(KEY_SIZE).ok_or("网格缺少缓存标识")?;
    if !key.iter().all(u8::is_ascii_hexdigit) || vertices.len() > 36_000_000 {
        return Err("网格或缓存标识无效".into());
    }
    let key = String::from_utf8(key.to_vec()).map_err(|_| "网格缓存标识无效")?;
    {
        let mut cache = cache.0.lock().map_err(|_| "无法读取本机网格缓存")?;
        if cache.shapes.contains_key(&key) {
            cache.touch(&key);
            return Ok(());
        }
    }
    let vertices = vertices.to_vec();
    let shape = tauri::async_runtime::spawn_blocking(move || Shape::from_bytes(&vertices))
        .await
        .map_err(|error| error.to_string())??;
    let mut cache = cache.0.lock().map_err(|_| "无法写入本机网格缓存")?;
    if cache.shapes.contains_key(&key) {
        return Ok(());
    }
    cache.insert(key, shape)
}

#[derive(Deserialize)]
pub struct Instance {
    key: String,
    position: [f64; 3],
    rotation: [f64; 4],
}

impl Instance {
    fn pose(&self) -> Result<Pose, String> {
        let [x, y, z, w] = self.rotation;
        let q = Quaternion::new(w, x, y, z);
        if !self
            .position
            .iter()
            .chain(self.rotation.iter())
            .all(|v| v.is_finite())
            || (q.norm() - 1.).abs() > 1e-4
        {
            return Err("本机碰撞检查收到无效位姿".into());
        }
        Ok(Pose::from_parts(
            Translation3::from(Vector::from(self.position)),
            UnitQuaternion::new_normalize(q),
        ))
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ContactZone {
    Sphere {
        center: [f64; 3],
        radius: f64,
    },
    Cylinder {
        center: [f64; 3],
        axis: [f64; 3],
        radius: f64,
        half: f64,
    },
    Rim {
        inner: Option<f64>,
        center: [f64; 3],
        axis: [f64; 3],
        radius: f64,
        half: f64,
    },
}

impl ContactZone {
    fn includes(&self, point: &Point) -> bool {
        match self {
            Self::Sphere { center, radius } => {
                (point - Point::from(*center)).norm_squared() <= radius * radius
            }
            Self::Cylinder {
                center,
                axis,
                radius,
                half,
            }
            | Self::Rim {
                inner: _,
                center,
                axis,
                radius,
                half,
            } => {
                let delta = point - Point::from(*center);
                let axis = Vector::from(*axis);
                let axial = delta.dot(&axis);
                if axial.abs() > *half {
                    return false;
                }
                let radial = (delta - axis * axial).norm_squared();
                match self {
                    Self::Rim { inner: Some(inner), .. } => {
                        radial >= inner.powi(2) && radial <= radius.powi(2)
                    }
                    Self::Rim { .. } => {
                        radial >= (radius - 1.2).max(0.).powi(2) && radial <= (radius + 0.6).powi(2)
                    }
                    _ => radial <= radius * radius,
                }
            }
        }
    }
}

#[derive(Deserialize)]
pub struct PairZones {
    a: usize,
    b: usize,
    zones: Vec<ContactZone>,
}
#[derive(Serialize)]
pub struct Collision {
    a: usize,
    b: usize,
    point: [f64; 3],
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultReport {
    collisions: Vec<Collision>,
    checked_pairs: usize,
    query_ms: f64,
    estimated_cache_bytes: usize,
}

#[tauri::command]
pub async fn compare_collision_meshes(
    instances: Vec<Instance>,
    exemptions: Vec<PairZones>,
    cache: tauri::State<'_, Cache>,
) -> Result<ResultReport, String> {
    if instances.len() > 250 || exemptions.len() > 4096 {
        return Err("本机碰撞检查超过装配上限".into());
    }
    let (shapes, cache_bytes) = {
        let mut cache = cache.0.lock().map_err(|_| "无法读取本机网格缓存")?;
        let mut shapes = Vec::with_capacity(instances.len());
        for item in &instances {
            let shape = cache
                .shapes
                .get(&item.key)
                .ok_or("零件网格已从本机缓存移除")?
                .clone();
            cache.touch(&item.key);
            shapes.push(shape);
        }
        (shapes, cache.bytes)
    };
    tauri::async_runtime::spawn_blocking(move || {
        inspect(instances, shapes, exemptions, cache_bytes)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn inspect(
    instances: Vec<Instance>,
    shapes: Vec<Arc<Shape>>,
    exemptions: Vec<PairZones>,
    estimated_cache_bytes: usize,
) -> Result<ResultReport, String> {
    let start = Instant::now();
    let poses: Vec<_> = instances
        .iter()
        .map(Instance::pose)
        .collect::<Result<_, _>>()?;
    let bounds: Vec<_> = shapes
        .iter()
        .zip(&poses)
        .map(|(shape, pose)| shape.mesh.local_aabb().transform_by(pose))
        .collect();
    let zones: HashMap<_, _> = exemptions
        .into_iter()
        .map(|entry| ((entry.a, entry.b), entry.zones))
        .collect();
    let mut collisions = Vec::new();
    let mut checked_pairs = 0;
    for a in 0..poses.len() {
        for b in a + 1..poses.len() {
            let Some(overlap) = bounds[a].intersection(&bounds[b]) else {
                continue;
            };
            if (overlap.maxs - overlap.mins).min() <= TOLERANCE {
                continue;
            }
            checked_pairs += 1;
            let allow = zones.get(&(a, b)).map(Vec::as_slice).unwrap_or_default();
            if let Some(point) = penetration(&shapes[a], &poses[a], &shapes[b], &poses[b], allow) {
                collisions.push(Collision {
                    a,
                    b,
                    point: point.into(),
                });
            }
        }
    }
    Ok(ResultReport {
        collisions,
        checked_pairs,
        query_ms: start.elapsed().as_secs_f64() * 1000.,
        estimated_cache_bytes,
    })
}

fn penetration(
    a: &Shape,
    pa: &Pose,
    b: &Shape,
    pb: &Pose,
    allowed: &[ContactZone],
) -> Option<Point> {
    let a_to_b = pb.inv_mul(pa);
    let mut candidates = Vec::new();
    let epsilon = TOLERANCE * 3.;
    for triangle in a.mesh.triangles() {
        let triangle = triangle.transformed(&a_to_b);
        let Some(na) = triangle.normal() else {
            continue;
        };
        let min = triangle.a.inf(&triangle.b).inf(&triangle.c);
        let max = triangle.a.sup(&triangle.b).sup(&triangle.c);
        candidates.clear();
        b.mesh
            .qbvh()
            .intersect_aabb(&Aabb::new(min, max), &mut candidates);
        for &id in &candidates {
            let other = b.mesh.triangle(id);
            let Some(nb) = other.normal() else {
                continue;
            };
            if na.dot(&nb).abs() > 0.999999_f64 {
                continue;
            }
            let Some(mid) = crossing_midpoint(&triangle, &other) else {
                continue;
            };
            for sa in [-epsilon, epsilon] {
                for sb in [-epsilon, epsilon] {
                    let point = mid + na.as_ref() * sa + nb.as_ref() * sb;
                    let world = pb * point;
                    if !allowed.iter().any(|zone| zone.includes(&world))
                        && b.inside(&point)
                        && a.inside(&a_to_b.inverse_transform_point(&point))
                    {
                        return Some(world);
                    }
                }
            }
        }
    }
    for (source, world, target, source_to_target) in
        [(a, pa, b, a_to_b), (b, pb, a, a_to_b.inverse())]
    {
        let count = source.mesh.indices().len();
        let stride = (count / 180).max(1);
        for triangle in source.mesh.triangles().step_by(stride) {
            for local in [triangle.a, triangle.center()] {
                let point = world * local;
                if !allowed.iter().any(|zone| zone.includes(&point))
                    && target.inside(&(source_to_target * local))
                {
                    return Some(point);
                }
            }
        }
        for triangle in source.mesh.triangles().step_by((count / 120).max(1)) {
            let Some(normal) = triangle.normal() else {
                continue;
            };
            for offset in [-epsilon, epsilon] {
                let local = triangle.center() + normal.as_ref() * offset;
                let point = world * local;
                if !allowed.iter().any(|zone| zone.includes(&point))
                    && source.inside(&local)
                    && target.inside(&(source_to_target * local))
                {
                    return Some(point);
                }
            }
        }
    }
    None
}

// A non-coplanar triangle intersection is a segment. Test both sets of
// triangle edges to find the two ends before sampling the common interior.
fn crossing_midpoint(a: &Triangle, b: &Triangle) -> Option<Point> {
    let mut points = [Point::origin(); 6];
    let mut count = 0;
    for (from, target) in [(a, b), (b, a)] {
        let vertices = from.vertices();
        for i in 0..3 {
            let direction = vertices[(i + 1) % 3] - vertices[i];
            if direction.norm_squared() <= f64::EPSILON {
                continue;
            }
            let ray = Ray::new(vertices[i], direction);
            if let Some(hit) = target.cast_local_ray(&ray, 1., false) {
                points[count] = ray.point_at(hit);
                count += 1;
            }
        }
    }
    let mut segment = None;
    let mut longest = TOLERANCE * TOLERANCE;
    for i in 0..count {
        for j in i + 1..count {
            let length = (points[i] - points[j]).norm_squared();
            if length > longest {
                longest = length;
                segment = Some(points[i] + (points[j] - points[i]) * 0.5);
            }
        }
    }
    segment
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn collar_contact_stays_in_the_annulus() {
        let zone: ContactZone = serde_json::from_str(
            r#"{"kind":"rim","center":[0,4,0],"axis":[0,1,0],"radius":3.22,"inner":2.85,"half":0.81}"#
        ).unwrap();
        assert!(zone.includes(&Point::new(3.2, 4., 0.)));
        assert!(!zone.includes(&Point::new(2., 4., 0.)));
        assert!(!zone.includes(&Point::new(3.2, 5., 0.)));
        assert!(!zone.includes(&Point::new(3.3, 4., 0.)));
    }

    fn cube(edge: f64) -> Shape {
        let (vertices, indices) =
            parry3d_f64::shape::Cuboid::new(Vector::repeat(edge / 2.)).to_trimesh();
        Shape {
            mesh: TriMesh::new(vertices, indices),
            estimated_bytes: 0,
        }
    }
    fn placed(key: &str, x: f64) -> Instance {
        Instance {
            key: key.into(),
            position: [x, 0., 0.],
            rotation: [0., 0., 0., 1.],
        }
    }

    #[test]
    fn collision_distinguishes_tolerance_containment_and_overlap() {
        let box_a = Arc::new(cube(10.));
        let box_b = Arc::new(cube(10.));
        let run = |x, b: Arc<Shape>| {
            inspect(
                vec![placed("a", 0.), placed("b", x)],
                vec![box_a.clone(), b],
                vec![],
                0,
            )
            .unwrap()
            .collisions
            .len()
        };
        assert_eq!(run(11., box_b.clone()), 0);
        assert_eq!(run(10., box_b.clone()), 0);
        assert_eq!(run(9.98, box_b.clone()), 0);
        assert_eq!(run(9., box_b.clone()), 1);
        assert_eq!(run(0., box_b), 1);
        assert_eq!(run(0., Arc::new(cube(2.))), 1);
    }

    #[test]
    fn permitted_contact_only_affects_its_local_volume() {
        let model = Arc::new(cube(10.));
        let run = |radius| {
            inspect(
                vec![placed("a", 0.), placed("b", 9.)],
                vec![model.clone(), model.clone()],
                vec![PairZones {
                    a: 0,
                    b: 1,
                    zones: vec![ContactZone::Sphere {
                        center: [4.5, 0., 0.],
                        radius,
                    }],
                }],
                0,
            )
            .unwrap()
            .collisions
            .len()
        };
        assert_eq!(run(10.), 0);
        assert_eq!(run(0.4), 1);
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct BenchmarkScenario {
        name: String,
        instances: Vec<Instance>,
        exemptions: Vec<PairZones>,
        reference_ms: f64,
        reference_pairs: Vec<[usize; 2]>,
    }

    #[derive(Deserialize)]
    struct Benchmark {
        meshes: Vec<String>,
        scenarios: Vec<BenchmarkScenario>,
    }

    #[test]
    #[ignore = "requires scripts/prepare-desktop-benchmark.mjs"]
    fn compare_r01_s() {
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../.sites-runtime/desktop-benchmark");
        let input = std::fs::read(directory.join("input.json")).unwrap();
        let Benchmark { meshes, scenarios } = serde_json::from_slice(&input).unwrap();
        let started = Instant::now();
        let mut cache = MeshCache::default();
        let mut transfer_bytes = 0;
        for file in meshes {
            let bytes = std::fs::read(directory.join(&file)).unwrap();
            transfer_bytes += bytes.len();
            cache
                .insert(file, Shape::from_bytes(&bytes).unwrap())
                .unwrap();
        }
        println!(
            "Native build of {} cached meshes: {:.1} ms, {} input bytes, {} estimated cache bytes",
            cache.shapes.len(),
            started.elapsed().as_secs_f64() * 1000.,
            transfer_bytes,
            cache.bytes
        );
        let mut previous = None;
        for scenario in scenarios {
            let shapes = scenario
                .instances
                .iter()
                .map(|instance| cache.shapes[&instance.key].clone())
                .collect();
            let report =
                inspect(scenario.instances, shapes, scenario.exemptions, cache.bytes).unwrap();
            let rust: std::collections::BTreeSet<_> = report
                .collisions
                .iter()
                .map(|collision| [collision.a, collision.b])
                .collect();
            let reference: std::collections::BTreeSet<_> =
                scenario.reference_pairs.into_iter().collect();
            println!("{}: TypeScript {:.1} ms / {} pairs; Rust {:.1} ms / {} pairs; Rust only {:?}; TypeScript only {:?}",scenario.name,scenario.reference_ms,reference.len(),report.query_ms,rust.len(),rust.difference(&reference).collect::<Vec<_>>(),reference.difference(&rust).collect::<Vec<_>>());
            if let Some(baseline) = previous.replace(rust.clone()) {
                assert!(
                    rust.difference(&baseline)
                        .any(|pair| reference.contains(pair)),
                    "the shifted pin must create a shared finding"
                );
            }
        }
    }
}
