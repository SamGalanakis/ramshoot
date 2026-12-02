# Ramshoot — Headless 254-Bot Match Server Benchmark (`BENCH-254.md`)

**Date:** 2026-12-02  
**Host:** Linux x86-64, AMD Ryzen 9 5950X (16 cores / 32 threads)  
**Toolchain:** Hirsel `cf926211`, `--release` (LLVM backend)  
**Benchmark Package:** `bench_254` (`ramshoot.ai/bench_254`) over pure-Hirsel `sim` (`ramshoot.ai/sim`) bound to upstream `hirsel.ai/physics@1` (`d806bd71`), `hirsel.ai/math3d@1` (`3f059e6e`), `hirsel.ai/voxel@1` (`7ed74e76`), `hirsel.ai/netcode@1` (`69400571`, pure), and `hirsel.ai/bitpack@1` (`214dc087`)

---

## 1. Workload Description

Every simulated tick executes the full deterministic server workload strictly inside Hirsel `bound bytes 0 { ... }` (zero heap allocations permitted):
- **254 active bots** running deterministic steering/aim AI as `hirsel.ai/physics` kinematic swept-capsule characters (`physics.character`, stepped via `physics.step_world_with_voxels` in 1-unit mode and partitioned in parallel via `physics.step_character_shard` / `merge_character_shard` / `step_world_after_characters` in sharded mode) against 32 pre-materialized `hirsel.ai/voxel` `32³` chunks (`4 × 2 × 4` chunks = `128 × 64 × 128` voxels at native `WorldConfig.voxel_size_m = 0.5` = `64 m × 32 m × 64 m` arena).
- **16 Box3D dynamic crates** (`physics.create_body`, Soft Step solver) colliding with the voxel arena and the characters.
- **Fixed-step ballistics** (`physics.World.projectiles` + `ProjectileHit` records): stepped inside `physics.step_world_with_voxels` / `step_world_after_characters`, with enemy hitbox tests (`ray_vs_capsule` / `ray_vs_obb`) against the tick's `PoseRing` frame through an XZ player broadphase.
- **64-tick `PoseRing` hitbox recording** (single caller-sized 254-player `new_pose_ring(254)`) backing `rewind_ballistic_query` lag compensation via `physics.voxel_collide.with_static_world`.
- **Deterministic 12-byte voxel carves** (`voxel.VoxelCarveCmd`) via `voxel.apply_carve_cmd` on explosive `HitVoxel` events and periodic structural blasts, with `A3` air-visibility refresh.
- **254 client snapshot packets per tick** scheduled and wire-encoded through upstream **`hirsel.ai/netcode`** (`NetServer`, `ViewerSlice`, `PriorityScheduler`, `ServerBaselines`, `netcode.wire` bitpacking) strictly under the `≤ 1,200 B` UDP MTU ceiling.

Three threading topologies are measured identically at **60 Hz (300 ticks)** and **120 Hz (600 ticks)**:
1. **`1-unit`**: Simulation + all 254 client snapshot encodings sequentially in one unit.
2. **`4-shard`**: Lead unit fans out zero-copy `Shared[CharTickFrame]` and `Shared[SnapshotFrame]` (plus `Latest[SnapshotFrame]`) to **4 persistent worker units** (63–64 characters & viewers each), parallelizing both character physics (`step_character_shard`) and `ViewerSlice` snapshot encoding.
3. **`8-shard`**: Same character-physics + `ViewerSlice` encoder fan-out across **8 persistent worker units** (31–32 characters & viewers each).

---

## 2. Measured Tick Latencies (`ms`)

### 60 Hz Match (`16.67 ms` tick budget)

| Topology | Sim p50 | Sim p95 | Sim p99 | Sim max | **Total p50** | **Total p95** | **Total p99** | **Total max** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 5.348 | 6.474 | 7.556 | 8.264 | **24.990** | **27.857** | **29.370** | **30.800** | **0** |
| **4-shard** | 2.669 | 4.673 | 6.414 | 7.552 | **9.185** | **14.220** | **16.820** | **21.143** | **0** |
| **8-shard** | 1.746 | 3.527 | 4.383 | 4.877 | **5.231** | **10.900** | **12.428** | **14.156** | **0** |

- Activity (300 ticks): `13,270` shots, `1,455` hits, `180` carves. Packet checksum across all three topologies: **`ee3978713aa7b214`** (bit-identical).

### 120 Hz Match (`8.33 ms` tick budget)

| Topology | Sim p50 | Sim p95 | Sim p99 | Sim max | **Total p50** | **Total p95** | **Total p99** | **Total max** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 5.098 | 6.765 | 7.751 | 11.370 | **24.547** | **28.692** | **33.930** | **38.773** | **0** |
| **4-shard** | 2.164 | 2.781 | 3.099 | 4.838 | **7.675** | **8.870** | **9.530** | **12.878** | **0** |
| **8-shard** | 1.527 | 2.058 | 2.312 | 4.042 | **4.632** | **5.312** | **5.935** | **7.246** | **0** |

- Activity (600 ticks): `26,480` shots, `2,802` hits, `364` carves. Packet checksum across all three topologies: **`cf1b2d5ce30a00e0`** (bit-identical).

### Budget status: **120 Hz sharded p99 `< 8.33 ms` — PASS (`5.935 ms` p99, `7.246 ms` max on 8-shard)**

Restoring native `WorldConfig.voxel_size_m = 0.5` (32 chunks vs 256), adopting `physics@d806bd71`'s direct capsule-vs-voxel contact generation + `voxel.world_chunk_slot` O(1) lookup, and sharding both `physics.step_character_shard` and `netcode.types.ViewerSlice` encoding across 8 persistent worker units cut 120 Hz 8-shard total p99 from `60.705 ms` to **`5.935 ms`** (`10.2×` speedup), with even the worst-case max tick (`7.246 ms`) clearing the `8.33 ms` 120 Hz budget with `> 1.0 ms` of headroom.

---

## 3. `P3` Duel-Set & Packet Byte Budget Measurements

| Metric | 60 Hz Measured | 120 Hz Measured | Spec Budget | Status |
|---|---:|---:|---:|---|
| **UDP Wire Packet Size (min / avg / max)** | `1,180 / 1,198 / 1,200 B` | `1,180 / 1,198 / 1,200 B` | `≤ 1,200 B` | **PASS** |
| **Entities Packed / Packet** | **78** | **80** | `≥ 45` target | **PASS** |
| **`P3` Duel-Set Enemies / Tick** | **16 / 16** | **16 / 16** | `16` every tick | **PASS** |
| **Worst-Case Entity Age** | **24 ticks** | **25 ticks** | `≤ 30 ticks` | **PASS** |
| **Hot-Loop Allocations (`bound bytes 0`)** | **`0` refusals** | **`0` refusals** | `0 B` | **PASS** |
| **120 Hz Sharded Total p99** | — | **`5.935 ms` (8-shard)** | `< 8.33 ms` | **PASS** |

---

## 4. Cross-Target Determinism Gate (`determinism`)

- Seed `0x52414d53484f4f54`, `120` ticks @ `60 Hz` (254 physics characters + 16 Box3D crates on native `0.5 m` 32-chunk arena, 5,562 shots, 485 hits, 81 carves, 1,447 voxels carved, 16-viewer `hirsel.ai/netcode` packet stream, `max_wire_bytes = 1,200 B`, `alloc_failures = 0`):
- `state_sha256    = 5531c58b18fbf2c9e0c902d6ca1e6d3e0f47bc506d157e0c45ae56158eeaac72`
- `packet_sha256   = f22dde5e000d5e72b0776768bcfdc84db3e0609ab3ffb18edbc900dc0239abc1`
- `combined_sha256 = 2d377feb43fd823ada76206b36ef2ac1c2c2c95f7e749db7c78c2bd27c79f814`
- Verified byte-identical between dev (`hirsel test`) and LLVM `--release` builds and pinned in `determinism/determinism_laws.hirsel`. `state_sha256` covers `physics.hash_world_sha256` (bodies + characters) alongside player, projectile and chunk state.
