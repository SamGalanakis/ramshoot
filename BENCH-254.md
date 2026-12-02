# Ramshoot — Headless 254-Bot Match Server Benchmark (`BENCH-254.md`)

**Date:** 2026-12-02  
**Host:** Linux x86-64, AMD Ryzen 9 5950X (16 cores / 32 threads)  
**Toolchain:** Hirsel `cf926211`, `--release` (LLVM backend)  
**Benchmark Package:** `bench_254` (`ramshoot.ai/bench_254`) over pure-Hirsel `sim` (`ramshoot.ai/sim`) bound to upstream `hirsel.ai/physics@1` (`88217262`), `hirsel.ai/math3d@1` (`3f059e6e`), `hirsel.ai/voxel@1` (`f4fc3e44`), and `hirsel.ai/netcode@1` (`eb4901e7`, transitively pinning `hirsel.ai/bitpack@1` `ac346020`)

---

## 1. Workload Description

Every simulated tick executes the full deterministic server workload strictly inside Hirsel `bound bytes 0 { ... }` (zero heap allocations permitted):
- **254 active bots** running deterministic steering/aim AI as `hirsel.ai/physics` kinematic swept-capsule characters (`physics.character`, stepped by `physics.step_world_with_voxels`) against 256 pre-materialized `hirsel.ai/voxel` `32³` chunks (`8 × 4 × 8` chunks = `256 × 128 × 256` voxels at the physics-fixed 0.25 m edge = 64 m × 32 m × 64 m arena).
- **16 Box3D dynamic crates** (`physics.create_body`, Soft Step solver) colliding with the voxel arena and the characters.
- **Fixed-step ballistics** (`physics.ballistics.ProjectilePool`): `integrate_ballistic_step` + `trace_ballistic_segment` voxel DDA with material penetration/ricochet, then enemy hitbox tests (`ray_vs_capsule` / `ray_vs_obb`) against the tick's `PoseRing` frame through an XZ player broadphase.
- **64-tick `PoseRing` hitbox recording** (4 rings × 64 poses for 254 players) backing `rewind_ballistic_query` lag compensation.
- **Deterministic 12-byte voxel carves** (`voxel.VoxelCarveCmd`) via `voxel.apply_carve_cmd` on explosive `ImpactVoxel` events and periodic structural blasts, with `A3` air-visibility refresh.
- **254 client snapshot packets per tick** scheduled and wire-encoded through upstream **`hirsel.ai/netcode`** (`NetServer`, `PriorityScheduler`, `ServerBaselines`, `netcode.wire` bitpacking) strictly under the `≤ 1,200 B` UDP MTU ceiling.

Three threading topologies are measured identically at **60 Hz (300 ticks)** and **120 Hz (600 ticks)**:
1. **`1-unit`**: Simulation + all 254 client snapshot encodings sequentially in one unit.
2. **`4-shard`**: Sim unit publishes `Shared[SnapshotFrame]` to **4 persistent encoder units** (63–64 viewers each).
3. **`8-shard`**: Same fan-out across **8 persistent encoder units** (31–32 viewers each).

---

## 2. Measured Tick Latencies (`ms`)

### 60 Hz Match (`16.67 ms` tick budget)

| Topology | Sim p50 | Sim p95 | Sim p99 | Sim max | **Total p50** | **Total p95** | **Total p99** | **Total max** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 28.157 | 39.773 | 47.274 | 49.381 | **47.013** | **64.943** | **74.969** | **75.821** | **0** |
| **4-shard** | 28.884 | 34.809 | 36.471 | 37.819 | **34.692** | **40.978** | **43.372** | **49.917** | **0** |
| **8-shard** | 28.932 | 33.215 | 34.879 | 36.032 | **32.404** | **36.501** | **38.366** | **39.292** | **0** |

- Activity (300 ticks): `13,621` shots, `1,203` hits, `215` carves. Packet checksum across topologies: **`be23c942e8909f3f`** (bit-identical).

### 120 Hz Match (`8.33 ms` tick budget)

| Topology | Sim p50 | Sim p95 | Sim p99 | Sim max | **Total p50** | **Total p95** | **Total p99** | **Total max** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 29.756 | 37.126 | 43.564 | 47.075 | **51.252** | **60.390** | **68.965** | **75.482** | **0** |
| **4-shard** | 32.318 | 52.652 | 64.622 | 114.012 | **38.851** | **77.743** | **90.713** | **157.706** | **0** |
| **8-shard** | 31.354 | 39.524 | 48.661 | 54.165 | **35.221** | **45.937** | **60.705** | **71.638** | **0** |

- Activity (600 ticks): `26,882` shots, `2,540` hits, `403` carves. Packet checksum across topologies: **`ac435b4db9f6cf1b`** (bit-identical).
- Tail percentiles vary run to run on a shared host (a previous run of the same build measured 8-shard p99 `45.574 ms`, 4-shard p99 `49.220 ms`); the sim p50 of ~30 ms is stable.

### Budget status: **120 Hz sharded p99 `< 8.33 ms` — FAIL**

The encoder side still fits (sharded total − sim ≈ 3–6 ms). The miss is the simulation tick: `physics.step_world_with_voxels` takes **~30 ms** per tick and accounts for essentially the whole sim time. Profiling it in isolation:
- With all 254 characters inactive the same world step (16 crates + voxels) takes **~13 µs**, so the cost is the character stage: **~120 µs per grounded character**, stepped serially.
- `collide_shape_with_voxels` runs a GJK `narrowphase.collide_shapes` per exposed 0.25 m voxel in the capsule AABB on each sweep iteration. At 0.25 m, a 0.35 m-radius capsule footprint covers ~4× the voxels it did on the former 0.5 m grid.
- `voxel_collide.find_chunk_index` scans `grid.coords` linearly (~215 ns per lookup over 256 chunks vs ~26 ns over 1 chunk). This is secondary: halving the arena to 128 chunks did not move the world step.
- `physics.World` exposes no sharded or parallel character stage, so Ramshoot cannot split the 254 characters across units.

These are recorded as `// Hirsel gap:` comments in `sim/sim.hirsel` and need an upstream `hirsel.ai/physics` fix (cheaper voxel-vs-capsule contact generation, `voxel.world_chunk_slot` lookup, partitioned character stepping).

---

## 3. `P3` Duel-Set & Packet Byte Budget Measurements

| Metric | 60 Hz Measured | 120 Hz Measured | Spec Budget | Status |
|---|---:|---:|---:|---|
| **UDP Wire Packet Size (min / avg / max)** | `1,180 / 1,195 / 1,199 B` | `1,180 / 1,195 / 1,199 B` | `≤ 1,200 B` | **PASS** |
| **Entities Packed / Packet** | **78** | **83** | `≥ 45` target | **PASS** |
| **`P3` Duel-Set Enemies / Tick** | **16 / 16** | **16 / 16** | `16` every tick | **PASS** |
| **Worst-Case Entity Age** | **25 ticks** | **25 ticks** | `≤ 30 ticks` | **PASS** |
| **Hot-Loop Allocations (`bound bytes 0`)** | **`0` refusals** | **`0` refusals** | `0 B` | **PASS** |
| **120 Hz Sharded Total p99** | — | **`60.705 ms` (8-shard)** | `< 8.33 ms` | **FAIL** (physics character stage, §2) |

---

## 4. Cross-Target Determinism Gate (`determinism`)

- Seed `0x52414d53484f4f54`, `120` ticks @ `60 Hz` (254 physics characters + 16 Box3D crates, 5,566 shots, 444 hits, 88 carves, 10,866 voxels carved, 16-viewer `hirsel.ai/netcode` packet stream, `max_wire_bytes = 1,199 B`, `alloc_failures = 0`):
- `state_sha256    = cc2304d231b46bf6078699a90a6ef1be0e3acc4685e1ce3435febd8a138877cf`
- `packet_sha256   = 75dd91c80ad16e81dfcac4deb50a4e2ab35d9bd7f9172015825d57567ec61036`
- `combined_sha256 = 4dd8952435f148fce1057e7e548805b53a83953718c094a1e5051f1e9f292c59`
- Verified byte-identical between dev (`hirsel test`) and LLVM `--release` builds and pinned in `determinism/determinism_laws.hirsel`. `state_sha256` covers `physics.hash_world_sha256` (bodies + characters) alongside player, projectile and chunk state.
